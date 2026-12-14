// 옴니스 코어 C3 — 관계 가리기 · 반영할 것 · 카드 도우미. 실행: pnpm test:unit — DB 없이, 가짜 모델로.
import { test } from "node:test"
import assert from "node:assert/strict"
import { classifyConfig } from "../classify/config"
import type { ClassifyMsg } from "../classify/filter"
import { classify, type Caller } from "../classify/pipeline"
import type { ClassifyInput } from "../classify/source"
import { candidateLine, decideRelation, jevRelateQuestion, parseJevRelate, parseRelate, rankCandidates, relatePrompt, relateSwitch, RELATE_INSTRUCTIONS, sameVerdict, type RelateCandidate } from "./relate"
import { gatewayJev, jevBody, JevError, JEV_MODEL, JEV_URL, type JevCall } from "./jev"
import { changeOf, editsFrom, parseCardDate } from "./marks"
import { recordUpdateData } from "./record-edit"
import type { ProposalFields } from "@/lib/record-payload"

const d = (s: string) => new Date(`${s}T00:00:00Z`)
const company = { id: "company", kind: "COMPANY" }
const msg = (id: string, content: string, at = "2026-12-01T10:00:00+09:00"): ClassifyMsg => ({ id, at: new Date(at), author: "가나다", content, task: null, room: company })
const cand = (id: string, title: string, date: string | null, ref: Partial<RelateCandidate["ref"]> = {}): RelateCandidate => ({
  ref: { kind: "proposal", id, status: "pending", ...ref } as RelateCandidate["ref"],
  title,
  date: date ? d(date) : null,
  kind: "FORUM",
  organizer: null,
  periodRaw: null,
})

test("스위치 — 기본 jev, off · gemini 만 따로. 모르는 값은 jev", () => {
  assert.equal(relateSwitch(undefined), "jev")
  assert.equal(relateSwitch("off"), "off")
  assert.equal(relateSwitch(" Gemini "), "gemini")
  assert.equal(relateSwitch("jev"), "jev")
  assert.equal(relateSwitch("zzz"), "jev")
  assert.equal(classifyConfig({}).relateModel, "gemini-3.5-flash-lite")
})

test("후보 — 제목이 겹치는 것만, 날짜 · 종류가 가까운 것이 먼저, 5개까지", () => {
  const pool = [
    cand("a", "시험 포럼 발표", "2026-12-10"),
    cand("b", "시험 포럼 발표", "2024-12-10"),
    cand("c", "전혀 다른 일", "2026-12-10"),
    ...Array.from({ length: 6 }, (_, i) => cand(`x${i}`, `시험 포럼 다른 ${i}`, null)),
  ]
  const got = rankCandidates({ title: "시험 포럼 발표", date: d("2026-12-12"), kind: "FORUM" }, pool)
  assert.equal(got.length, 5)
  assert.equal(got[0].ref.id, "a")
  assert.ok(!got.some((c) => c.ref.id === "c"))
  assert.match(candidateLine(pool[0]), /^\[대기 제안·forum\] 시험 포럼 발표 \| 2026-12-10$/)
  assert.match(candidateLine(cand("r", "연혁 한 줄", "2026-01-02", { kind: "record" })), /^\[연혁·forum\]/)
})

test("지시문 — 한 번에 묻기(SAME · FIX · NEW + 번호)와 결과 규칙", () => {
  const p = relatePrompt({ at: new Date("2026-12-01T01:00:00Z"), task: null, text: "발표가 12/12 로 바뀌었습니다", title: "시험 포럼 발표" }, [cand("a", "시험 포럼 발표", "2026-12-10")])
  assert.ok(p.startsWith(RELATE_INSTRUCTIONS))
  assert.match(p, /"rel":"SAME\|FIX\|NEW","item"/)
  assert.match(p, /RESULT of an earlier event/)
  assert.match(p, /미선정/)
  assert.match(p, /\n1\. \[대기 제안·forum\] 시험 포럼 발표 \| 2026-12-10$/)
})

test("응답 해석 — 번호가 범위 밖 · 모양이 틀리면 null", () => {
  assert.deepEqual(parseRelate('{"rel":"FIX","item":2}', 3), { rel: "fix", item: 2 })
  assert.deepEqual(parseRelate('```json\n{"rel":"same","item":1}\n```', 1), { rel: "same", item: 1 })
  assert.deepEqual(parseRelate('{"rel":"NEW","item":0}', 3), { rel: "new", item: null })
  assert.equal(parseRelate('{"rel":"FIX","item":4}', 3), null)
  assert.equal(parseRelate('{"rel":"MAYBE"}', 3), null)
  assert.equal(parseRelate("모르겠습니다", 3), null)
})

// 계획서 C3 할 일 — 단위 시험 두 쌍
test("결과 규칙 — 「12/10 발표」 → 「발표 결과 미선정」 은 새것, 「12/10 발표」 → 「12/12 로 바뀜」 은 고침", () => {
  const cands = [cand("a", "시험 지원사업 발표 평가", "2026-12-10")]
  const result = decideRelation({ rel: "fix", item: 1 }, cands, { text: "시험 지원사업 발표 결과 미선정되었습니다", date: d("2026-12-10") })
  assert.deepEqual([result.rel, result.why], ["new", "result_notice"])
  const moved = decideRelation({ rel: "fix", item: 1 }, cands, { text: "시험 지원사업 발표가 12/12 로 바뀌었습니다", date: d("2026-12-12") })
  assert.deepEqual([moved.rel, moved.target?.ref.id], ["fix", "a"])
})

test("판정 — 같음인데 날짜가 다르면 고침, 후보 없음 · 해석 실패는 새것", () => {
  const cands = [cand("a", "시험 포럼", "2026-12-10")]
  assert.equal(decideRelation({ rel: "same", item: 1 }, cands, { text: "포럼 갑니다", date: d("2026-12-10") }).rel, "same")
  assert.deepEqual(Object.values(decideRelation({ rel: "same", item: 1 }, cands, { text: "포럼 갑니다", date: d("2026-12-11") })).slice(0, 1), ["fix"])
  assert.equal(decideRelation({ rel: "same", item: 1 }, [], { text: "x", date: null }).why, "no_candidates")
  assert.equal(decideRelation(null, cands, { text: "x", date: null }).why, "unparsed")
})

// ─── pipeline 의 관계별 결과 표(설계 2판 C-6 C3 단위 시험) ───

const input = (msgs: ClassifyMsg[]): ClassifyInput => ({
  since: new Date("2026-11-20T00:00:00Z"),
  until: new Date("2026-12-30T00:00:00Z"),
  msgs,
  used: new Set(),
  seen: new Set(),
  records: [],
  proposals: [],
  secrets: [],
  todayCreated: 0,
  monthKrw: 0,
})

/** 글 하나 → 후보 하나(「시험 포럼 발표」, 날짜는 글에 든 12/1x) · 관계는 정해 준 답 */
function fake(rel: string, date = "2026-12-12"): Caller & { stages: string[] } {
  const stages: string[] = []
  const f = (async (stage, prompt) => {
    stages.push(stage)
    const base = { finishReason: "STOP", inputTokens: 1, outputTokens: 1, costKrw: 0.01 }
    if (stage === "pick") return { ...base, text: JSON.stringify({ candidates: [{ reason: "발표", typeKey: "record", op: "create", messageIds: [1], title: "시험 포럼 발표", confidence: 0.8 }] }) }
    if (stage === "relate") return { ...base, text: rel }
    const line = prompt.split("## 대화\n")[1] ?? prompt
    return {
      ...base,
      text: JSON.stringify({
        grade: "general",
        confidential: false,
        reason: "발표",
        fields: { title: { value: "시험 포럼 발표", n: 1, quote: "시험 포럼 발표" }, kind: { value: "FORUM", n: 1, quote: "" }, starts_on: { value: date, n: 1, quote: line.includes("12/12") ? "12/12" : "" } },
      }),
    }
  }) as Caller & { stages: string[] }
  f.stages = stages
  return f
}

const cfg = { ...classifyConfig({}), mode: "on" as const }
const M = msg("m1", "공지드린 시험 포럼 발표 일정이 12/12 로 바뀌었습니다. 장소와 시간은 그대로입니다")

test("관계별 결과 — 같음: 근거만 · 고침(대기 제안): 갈아 끼우기 · 고침(연혁): 고치기 제안 · 고침(거절한 제안): 새 제안 + 표시 · 새것: 새 제안", async () => {
  const rows: [string, RelateCandidate, string, (r: Awaited<ReturnType<typeof classify>>) => void][] = [
    ["same", cand("p1", "시험 포럼 발표", "2026-12-12"), '{"rel":"SAME","item":1}', (r) => {
      assert.equal(r.outcomes.linked, 1)
      assert.deepEqual(r.links?.[0].target, { kind: "proposal", id: "p1", status: "pending" })
      assert.equal(r.actions.length, 0)
    }],
    ["fix-pending", cand("p1", "시험 포럼 발표", "2026-12-10"), '{"rel":"FIX","item":1}', (r) => {
      assert.equal(r.outcomes.created, 1)
      assert.deepEqual(r.actions[0].supersede, ["p1"])
      assert.equal(r.actions[0].relation?.rel, "fix")
    }],
    ["fix-record", cand("r1", "시험 포럼 발표", "2026-12-10", { kind: "record", status: undefined }), '{"rel":"FIX","item":1}', (r) => {
      assert.equal(r.outcomes.updated, 1)
      assert.equal(r.updates?.[0].objectId, "r1")
      assert.equal(r.actions.length, 0)
    }],
    ["fix-rejected", cand("p9", "시험 포럼 발표", "2026-12-10", { status: "rejected" }), '{"rel":"FIX","item":1}', (r) => {
      assert.equal(r.outcomes.created, 1)
      assert.deepEqual(r.actions[0].supersede, [])
      assert.match(r.actions[0].reason, /전에 판단한 제안과 비슷함/)
    }],
    ["new", cand("p1", "시험 포럼 발표", "2026-12-10"), '{"rel":"NEW","item":0}', (r) => {
      assert.equal(r.outcomes.created, 1)
      assert.deepEqual(r.actions[0].supersede, [])
      assert.equal(r.actions[0].relation?.rel, "new")
    }],
  ]
  for (const [name, c, answer, check] of rows) {
    const f = fake(answer)
    const r = await classify(input([M]), cfg, f, { mode: "on", relatePool: [c] })
    assert.deepEqual(f.stages, ["pick", "fill", "relate"], name)
    assert.equal(r.calls.relate, 1, name)
    assert.equal(r.samples[0].relation?.candidates, 1, name)
    check(r)
  }
})

test("관련 없음(후보 없음) — 모델을 부르지 않고 새 제안. dry 는 근거만 · 고치기도 「했을 것」 으로만 센다", async () => {
  const f = fake('{"rel":"SAME","item":1}')
  const r = await classify(input([M]), cfg, f, { mode: "on", relatePool: [cand("z", "전혀 다른 일", "2026-12-10")] })
  assert.deepEqual(f.stages, ["pick", "fill"])
  assert.equal(r.samples[0].relation?.why, "no_candidates")
  assert.equal(r.outcomes.created, 1)
  const dry = await classify(input([M]), { ...cfg, mode: "dry" }, fake('{"rel":"SAME","item":1}'), { mode: "dry", relatePool: [cand("p1", "시험 포럼 발표", "2026-12-12")] })
  assert.equal(dry.outcomes.would_link, 1)
})

test("새벽 분류(관계 가리기 없음)는 그대로 — relate 호출 · links · updates 가 없다", async () => {
  const f = fake('{"rel":"SAME","item":1}')
  const r = await classify(input([M]), cfg, f, { mode: "on" })
  assert.deepEqual(f.stages, ["pick", "fill"])
  assert.equal(r.calls.relate, undefined)
  assert.equal(r.costKrw.relate, undefined)
  assert.equal(r.links, undefined)
  assert.equal(r.updates, undefined)
  assert.equal(r.samples[0].relation, undefined)
})

// ─── 카드 도우미 ───

const F = (o: Partial<ProposalFields> = {}): ProposalFields => ({ kind: "FORUM", grade: "GENERAL", confidential: false, title: "시험 성과보고회", occurredOn: d("2026-12-10"), periodRaw: null, organizer: "시험기관", ...o })

test("바뀐 줄 — 날짜 · 주관 · 제목 순으로 처음 다른 칸", () => {
  assert.deepEqual(changeOf(F(), F({ occurredOn: d("2026-12-12") })), { from: "12/10", to: "12/12" })
  assert.deepEqual(changeOf(F(), F({ organizer: "다른기관" })), { from: "시험기관", to: "다른기관" })
  assert.equal(changeOf(F(), F()), null)
})

test("카드 날짜 · 고친 칸 — 바뀐 칸만, 읽을 수 없는 날짜는 버린다", () => {
  const now = d("2026-12-01")
  assert.equal(parseCardDate("2026.12.12", now)?.toISOString().slice(0, 10), "2026-12-12")
  assert.equal(parseCardDate("12/12", now)?.toISOString().slice(0, 10), "2026-12-12")
  assert.equal(parseCardDate("", now), null)
  assert.equal(parseCardDate("다음주", now), undefined)
  assert.deepEqual(
    editsFrom(F(), [
      { key: "title", value: "시험 성과보고회" },
      { key: "date", value: "2026-12-12" },
      { key: "organizer", value: "" },
    ], now),
    { occurredOn: "2026-12-12", organizer: null }
  )
  assert.deepEqual(editsFrom(F(), [{ key: "date", value: "다음주" }], now), {})
})

test("연혁 고치기 — 바뀐 칸만 쓰고, 날짜를 바꾸면 기간 표기도", () => {
  assert.deepEqual(recordUpdateData(F(), { title: "시험 성과보고회" }), {})
  assert.deepEqual(recordUpdateData(F({ periodRaw: "2026.12.10" }), { occurredOn: d("2026-12-12") }), { startsOn: d("2026-12-12"), periodRaw: "2026.12.12" })
  assert.deepEqual(recordUpdateData(F(), { organizer: " 다른기관 " }), { organizer: "다른기관" })
})

// ─── Jev(Gateway) ───

test("Jev 질문 — 같음 S1… · 고침 F1… · 새것 N(마지막). 지시문은 Gemini 와 같은 결과 규칙", () => {
  const q = jevRelateQuestion({ at: new Date("2026-12-11T01:00:00Z"), task: null, text: "발표가 12/12 로 바뀌었습니다", title: "시험 포럼 발표" }, [cand("p1", "시험 포럼 발표", "2026-12-10"), cand("p2", "시험 포럼 결과", null)])
  assert.deepEqual(Object.keys(q.criteria), ["S1", "S2", "F1", "F2", "N"])
  assert.match(q.criteria.F1, /시험 포럼 발표/)
  assert.ok(q.instructions.startsWith(RELATE_INSTRUCTIONS))
  assert.equal(Object.keys(JSON.parse(JSON.stringify(jevBody(q))).questions.relation.criteria).at(-1), "N")
  assert.match(q.state, /^새 정보: \(2026-12-11\) 발표가 12\/12 로 바뀌었습니다 — 뽑은 사실: 시험 포럼 발표$/)
})

test("Jev 답 해석 — N 은 새것, S/F+번호, 범위 밖 · 모르는 값은 null. 두 판정 비교는 새것끼리 번호를 보지 않는다", () => {
  assert.deepEqual(parseJevRelate("N", 2), { rel: "new", item: null })
  assert.deepEqual(parseJevRelate("S2", 2), { rel: "same", item: 2 })
  assert.deepEqual(parseJevRelate("F1", 2), { rel: "fix", item: 1 })
  for (const bad of ["S3", "F0", "X1", "", "1", "0"]) assert.equal(parseJevRelate(bad, 2), null, bad)
  assert.equal(sameVerdict({ rel: "fix", item: 1 }, { rel: "fix", item: 1 }), true)
  assert.equal(sameVerdict({ rel: "fix", item: 1 }, { rel: "fix", item: 2 }), false)
  assert.equal(sameVerdict({ rel: "new", item: null }, { rel: "new", item: 0 }), true)
  assert.equal(sameVerdict(null, { rel: "new", item: 0 }), true)
})

test("Gateway 요청 — 주소 · 고정 모델(별칭 아님) · 요청마다 ZDR · Bearer 키. 비용은 Gateway 값, 없으면 단가로", async () => {
  const q = jevRelateQuestion({ at: new Date(), task: null, text: "t", title: "시험" }, [cand("p1", "시험", null)])
  assert.equal(JEV_MODEL, "typesafe-ai/jev-1.14.0")
  assert.deepEqual(jevBody(q).providerOptions, { gateway: { zeroDataRetention: true } })
  const seen: { url: string; auth: string | null; body: ReturnType<typeof jevBody> }[] = []
  const answer = (cost?: string) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify({ model: JEV_MODEL, answers: { relation: { type: "choice", choice: "F1", confidence: 0.8, probabilities: { F1: 0.8, N: 0.2 } } }, usage: { input_tokens: 1000, output_tokens: 5 }, ...(cost ? { provider_metadata: { gateway: { cost } } } : {}) }), { status: 200 })
    }) as typeof fetch
  const a = await gatewayJev({ key: "k-test", fetchImpl: answer("0.00005") })(q)
  assert.equal(seen[0].url, JEV_URL)
  assert.equal(seen[0].auth, "Bearer k-test")
  assert.equal(seen[0].body.model, JEV_MODEL)
  assert.deepEqual(seen[0].body.providerOptions, { gateway: { zeroDataRetention: true } })
  assert.deepEqual(Object.keys(seen[0].body.questions), ["relation"])
  assert.equal(a.choice, "F1")
  assert.equal(a.costUsd, 0.00005)
  assert.ok(Math.abs(a.costKrw - 0.069) < 1e-9)
  const b = await gatewayJev({ key: "k-test", fetchImpl: answer() })(q)
  assert.ok(Math.abs(b.costUsd - 1000 * 0.042e-6) < 1e-12)
})

test("Gateway 실패 — 키 없음 · HTTP 오류 · 시간 초과 · 모르는 답은 JevError(까닭에 키가 없다)", async () => {
  const q = jevRelateQuestion({ at: new Date(), task: null, text: "t", title: "시험" }, [cand("p1", "시험", null)])
  await assert.rejects(gatewayJev({ key: "" })(q), (e) => e instanceof JevError && e.message === "키 없음")
  const status = (async () => new Response("no", { status: 429 })) as unknown as typeof fetch
  await assert.rejects(gatewayJev({ key: "k-secret", fetchImpl: status })(q), (e) => e instanceof JevError && e.message === "HTTP 429")
  const slow = ((_u: unknown, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("t"), { name: "TimeoutError" }))))) as unknown as typeof fetch
  await assert.rejects(gatewayJev({ key: "k-secret", fetchImpl: slow, timeoutMs: 20 })(q), (e) => e instanceof JevError && e.message === "시간 초과" && !e.message.includes("k-secret"))
  const odd = (async () => new Response(JSON.stringify({ answers: { relation: { type: "choice", choice: "Z9" } } }), { status: 200 })) as unknown as typeof fetch
  await assert.rejects(gatewayJev({ key: "k", fetchImpl: odd })(q), (e) => e instanceof JevError && e.message === "답 모양이 틀림")
})

const jevFake = (choice: string | Error): JevCall & { calls: number } => {
  const f = (async () => {
    f.calls++
    if (choice instanceof Error) throw choice
    return { choice, probabilities: { [choice]: 0.7 }, confidence: 0.7, inputTokens: 300, outputTokens: 0, costUsd: 0.00001, costKrw: 0.0138, model: JEV_MODEL, ms: 3 }
  }) as unknown as JevCall & { calls: number }
  f.calls = 0
  return f
}

test("Jev 로 가리기 — on 은 Jev 만(Gemini relate 없음), 비용은 relate · 합계에", async () => {
  const f = fake('{"rel":"NEW","item":0}')
  const j = jevFake("F1")
  const r = await classify(input([M]), cfg, f, { mode: "on", relatePool: [cand("p1", "시험 포럼 발표", "2026-12-10")], relateJev: j })
  assert.equal(j.calls, 1)
  assert.deepEqual(f.stages, ["pick", "fill"])
  assert.deepEqual(r.actions[0].supersede, ["p1"])
  assert.deepEqual({ rel: r.samples[0].relation?.rel, engine: r.samples[0].relation?.engine, p: r.samples[0].relation?.p }, { rel: "fix", engine: "jev", p: 0.7 })
  assert.equal(r.samples[0].relation?.compare, undefined)
  assert.equal(r.calls.relate, 1)
  assert.equal(r.costKrw.relate, 0.014)
  assert.deepEqual(r.relateJev, { calls: 1, fallbacks: 0, costKrw: 0.014, compared: 0, agreed: 0 })
})

test("Jev 실패 · 해석 실패 — 그 건만 Gemini 로, 까닭을 남긴다", async () => {
  for (const [bad, why] of [[new JevError("시간 초과"), "시간 초과"], [new Error("x"), "오류"], ["S9", "답 해석 실패"]] as const) {
    const f = fake('{"rel":"FIX","item":1}')
    const r = await classify(input([M]), cfg, f, { mode: "on", relatePool: [cand("p1", "시험 포럼 발표", "2026-12-10")], relateJev: jevFake(bad) })
    assert.deepEqual(f.stages, ["pick", "fill", "relate"], why)
    assert.deepEqual(r.actions[0].supersede, ["p1"], why)
    assert.deepEqual({ engine: r.samples[0].relation?.engine, fallback: r.samples[0].relation?.fallback }, { engine: "gemini", fallback: why })
    assert.equal(r.relateJev?.fallbacks, 1, why)
  }
})

test("dry — Jev · Gemini 를 둘 다 불러 나란히 남기고, 판정은 Jev 를 따른다", async () => {
  const f = fake('{"rel":"NEW","item":0}')
  const r = await classify(input([M]), { ...cfg, mode: "dry" }, f, { mode: "dry", relatePool: [cand("p1", "시험 포럼 발표", "2026-12-10")], relateJev: jevFake("F1") })
  assert.deepEqual(f.stages, ["pick", "fill", "relate"])
  assert.deepEqual(r.samples[0].relation?.compare, { jev: { rel: "fix", item: 1, p: 0.7 }, gemini: { rel: "new", item: null }, same: false })
  assert.equal(r.samples[0].relation?.rel, "fix")
  assert.deepEqual(r.relateJev, { calls: 1, fallbacks: 0, costKrw: 0.014, compared: 1, agreed: 0 })
  assert.equal(r.calls.relate, 2)
})
