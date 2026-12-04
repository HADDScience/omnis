// 옴니스 코어 C3 — 관계 가리기 · 반영할 것 · 카드 도우미. 실행: pnpm test:unit — DB 없이, 가짜 모델로.
import { test } from "node:test"
import assert from "node:assert/strict"
import { classifyConfig } from "../classify/config"
import type { ClassifyMsg } from "../classify/filter"
import { classify, type Caller } from "../classify/pipeline"
import type { ClassifyInput } from "../classify/source"
import { candidateLine, decideRelation, parseRelate, rankCandidates, relatePrompt, relateSwitch, RELATE_INSTRUCTIONS, type RelateCandidate } from "./relate"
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

test("스위치 — 기본 gemini, off 만 끈다. jev 같은 다른 값은 gemini", () => {
  assert.equal(relateSwitch(undefined), "gemini")
  assert.equal(relateSwitch("off"), "off")
  assert.equal(relateSwitch("jev"), "gemini")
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
