// 옴니스 코어 분류(P8). 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { classifyConfig, classifyMode, classifySources } from "./config"
import { batches, dropReason, stageA, type ClassifyMsg } from "./filter"
import { parsePick, parseRecordFill, pickPrefix, pickPrompt } from "./prompts"
import { classify, StopRun, type Caller } from "./pipeline"
import type { ClassifyInput } from "./source"
import { recordType } from "../types/record"

const room = { id: "default-room", kind: "COMPANY" }
const msg = (id: string, content: string, at = "2026-11-30T01:00:00Z", task: string | null = null): ClassifyMsg => ({ id, at: new Date(at), author: "정우창", content, task, room })
const opt = { minChars: 20, used: new Set<string>(), seen: new Set<string>() }

test("설정 — 기본 off, 모델 · 상한은 env 로", () => {
  assert.equal(classifyMode(undefined), "off")
  assert.equal(classifyMode("DRY"), "dry")
  assert.equal(classifyMode("yes"), "off")
  const c = classifyConfig({})
  assert.equal(c.mode, "off")
  assert.equal(c.dailyProposals, 10)
  assert.equal(c.pickModel, "gemini-3.5-flash-lite")
  assert.equal(c.fillModel, "gemini-3.6-flash")
  const d = classifyConfig({ OMNIS_CLASSIFY: "on", OMNIS_CLASSIFY_PICK_MODEL: "x-lite", OMNIS_CLASSIFY_FILL_MODEL: "y", OMNIS_CLASSIFY_DAILY_PROPOSALS: "3", OMNIS_CLASSIFY_THINKING: "off" })
  assert.deepEqual([d.mode, d.pickModel, d.fillModel, d.dailyProposals, d.thinking], ["on", "x-lite", "y", 3, null])
})

test("단계 A — 시스템 · 짧은 글 · 인사만 · 근거로 쓴 글 · 본 글을 뺀다", () => {
  assert.equal(dropReason(msg("1", "__task_created__ 무엇"), opt), "system")
  assert.equal(dropReason(msg("2", "넵 확인했습니다!! 👍"), opt), "short")
  assert.equal(dropReason(msg("3", "감사합니다 수고하셨습니다 좋은 하루 되세요 안녕하세요 ㅎㅎㅎ"), opt), "greeting")
  assert.equal(dropReason(msg("4", "경기도경제과학진흥원 바이오 기술사업화 지원사업에 최종 선정되었습니다"), opt), null)
  assert.equal(dropReason(msg("7", "https://www.example.org/bric/biomarket/sales-event.do?mode=view&articleNo=10063109"), opt), "short")
  assert.equal(dropReason(msg("5", "경기도경제과학진흥원 바이오 기술사업화 지원사업에 최종 선정되었습니다"), { ...opt, used: new Set(["5"]) }), "used")
  assert.equal(dropReason(msg("6", "경기도경제과학진흥원 바이오 기술사업화 지원사업에 최종 선정되었습니다"), { ...opt, seen: new Set(["6"]) }), "seen")
  const a = stageA([msg("1", "__x"), msg("4", "경기도경제과학진흥원 바이오 기술사업화 지원사업에 최종 선정되었습니다")], opt)
  assert.equal(a.kept.length, 1)
  assert.equal(a.dropped.system, 1)
})

test("묶음 — 방 · 한국 날짜별, 크기로 자른다", () => {
  const ms = [
    msg("a", "x", "2026-11-30T14:59:00Z"), // 한국 11/30 23:59
    msg("b", "x", "2026-11-30T15:01:00Z"), // 한국 12/01
    msg("c", "x", "2026-11-30T16:00:00Z"),
    { ...msg("d", "x", "2026-11-30T16:00:00Z"), room: { id: "r2", kind: "COMPANY" } },
  ]
  assert.deepEqual(batches(ms, 40).map((b) => b.map((m) => m.id)), [["a"], ["b", "c"], ["d"]])
  assert.deepEqual(batches(ms.slice(1, 3), 1).map((b) => b.map((m) => m.id)), [["b"], ["c"]])
})

test("단계 B — 프롬프트 앞부분은 고정(캐시), 응답은 묶음에 있는 번호만", () => {
  const b1 = pickPrompt([recordType], [msg("1", "가")])
  const b2 = pickPrompt([recordType], [msg("2", "나")])
  const prefix = pickPrefix([recordType])
  assert.ok(b1.startsWith(prefix) && b2.startsWith(prefix))
  const raw = JSON.stringify({
    candidates: [
      { reason: "선정", typeKey: "record", op: "create", messageIds: [1, 9], title: "선정", confidence: 0.9 },
      { reason: "x", typeKey: "record", messageIds: [7], title: "범위 밖" },
      { reason: "x", typeKey: "none", messageIds: [1], title: "없음" },
      { reason: "계약", typeKey: "other", messageIds: [2], title: "NDA 체결", confidence: 2 },
      { reason: "x", typeKey: "agreement", messageIds: [1], title: "모르는 유형" },
    ],
  })
  const p = parsePick(raw, 3, ["record"])
  assert.equal(p.ok, true)
  assert.deepEqual(p.candidates.map((c) => [c.typeKey, c.messageNos, c.confidence]), [["record", [1], 0.9], ["other", [2], 1]])
  assert.equal(p.bad, 2)
  assert.equal(parsePick("잘린 {", 3, ["record"]).ok, false)
})

test("단계 C 응답 해석", () => {
  const f = parseRecordFill(JSON.stringify({ grade: "MAJOR", confidential: false, reason: "r", fields: { title: { value: "A 선정", n: 1, quote: "선정" }, kind: { value: "GRANT" }, organizer: null } }))
  assert.equal(f?.grade, "major")
  assert.deepEqual(f?.fields.title, { value: "A 선정", n: 1, quote: "선정" })
  assert.equal(f?.fields.organizer, undefined)
  assert.equal(parseRecordFill(JSON.stringify({ grade: "maybe" })), null)
})

// ─── 흐름 전체(가짜 모델) ───

const SEL = "경기도경제과학진흥원 2026 바이오 기술사업화 지원사업에 최종 선정되었습니다. 협약은 12월 5일입니다"
const AWD = "BIO KOREA 혁신상 수상 소식 전합니다! 시상은 2026-11-28 에 있었습니다 축하해주세요"

function input(over: Partial<ClassifyInput> = {}): ClassifyInput {
  return {
    since: new Date("2026-11-20T00:00:00Z"),
    until: new Date("2026-12-02T00:00:00Z"),
    msgs: [msg("m1", SEL, "2026-11-30T01:00:00Z"), msg("m2", "넵 확인했습니다 감사합니다 수고하셨습니다 좋은 하루 되세요 ㅎㅎ", "2026-11-30T02:00:00Z"), msg("m3", AWD, "2026-11-30T03:00:00Z")],
    used: new Set(),
    seen: new Set(),
    records: [],
    proposals: [],
    secrets: [],
    todayCreated: 0,
    monthKrw: 0,
    ...over,
  }
}

/** 단계 B 는 m1 · m3 를 record 로, C 는 프롬프트의 후보 제목에 따라 칸을 낸다 */
function fake(opts: { quoteFor?: Record<string, string>; truncatePick?: boolean; other?: boolean } = {}): Caller & { calls: string[] } {
  const calls: string[] = []
  const f = (async (stage, prompt) => {
    calls.push(stage)
    const base = { finishReason: opts.truncatePick && stage === "pick" ? "MAX_TOKENS" : "STOP", inputTokens: 100, outputTokens: 10, costKrw: stage === "pick" ? 0.1 : 0.5 }
    if (stage === "pick") {
      const lines = prompt.split("## 대화\n")[1].split("\n")
      const no = (needle: string) => lines.findIndex((l) => l.includes(needle)) + 1
      const candidates = [
        { reason: "선정", typeKey: "record", op: "create", messageIds: [no("최종 선정")], title: "경기도경제과학진흥원 지원사업 선정", confidence: 0.9 },
        { reason: "수상", typeKey: "record", op: "create", messageIds: [no("혁신상")], title: "BIO KOREA 혁신상 수상", confidence: 0.8 },
        ...(opts.other ? [{ reason: "계약", typeKey: "other", messageIds: [1], title: "NDA", confidence: 0.5 }] : []),
      ].filter((c) => c.messageIds[0] > 0)
      return { ...base, text: JSON.stringify({ candidates }) }
    }
    const lines = prompt.split("## 대화\n")[1].split("\n## 칸")[0].split("\n")
    const isSel = prompt.includes("- 제목(초안): 경기도")
    const n = lines.findIndex((l) => l.includes(isSel ? "최종 선정" : "혁신상")) + 1
    const titleQuote = opts.quoteFor?.[isSel ? "sel" : "awd"] ?? (isSel ? "지원사업에 최종 선정되었습니다" : "BIO KOREA 혁신상 수상")
    return {
      ...base,
      text: JSON.stringify({
        grade: isSel ? "major" : "general",
        confidential: false,
        reason: "r",
        fields: isSel
          ? { title: { value: "경기도경제과학진흥원 2026 바이오 기술사업화 지원사업 선정", n, quote: titleQuote }, kind: { value: "GRANT", n, quote: "지원사업" }, organizer: { value: "경기도경제과학진흥원", n, quote: "경기도경제과학진흥원" }, starts_on: { value: "2026-11-30", n, quote: "없는 날짜 구절" } }
          : { title: { value: "BIO KOREA 혁신상 수상", n, quote: titleQuote }, kind: { value: "AWARD", n, quote: "혁신상" }, starts_on: { value: "2026-11-28", n, quote: "2026-11-28" } },
      }),
    }
  }) as Caller & { calls: string[] }
  f.calls = calls
  return f
}

const cfg = { ...classifyConfig({}), mode: "dry" as const }

test("dry — 제안 둘을 「만들었을 것」 으로, 인용을 못 찾은 칸만 버린다(근거 대조)", async () => {
  const r = await classify(input(), cfg, fake(), { mode: "dry" })
  assert.equal(r.kept, 2)
  assert.equal(r.dropped.greeting + r.dropped.short, 1)
  assert.equal(r.outcomes.would_create, 2)
  assert.equal(r.actions.length, 2)
  const sel = r.actions.find((a) => a.fields.kind === "GRANT")!
  // 날짜 인용 「없는 날짜 구절」 은 원문에 없다 → 시작일을 버린다. 제목 · 기관은 남는다
  assert.equal(sel.fields.occurredOn, null)
  assert.equal(sel.fields.organizer, "경기도경제과학진흥원")
  assert.equal(sel.payload.kind, "grant")
  assert.equal(sel.payload.grade, "major")
  assert.equal(r.fields.starts_on.dropped, 1)
  assert.ok(sel.evidence.every((e) => e.sourceId === "m1" && e.quote && SEL.includes(e.quote)))
  assert.deepEqual(sel.evidence.map((e) => e.fieldKey).sort(), ["kind", "organizer", "title"])
  const awd = r.actions.find((a) => a.fields.kind === "AWARD")!
  assert.equal(awd.fields.occurredOn?.toISOString().slice(0, 10), "2026-11-28")
  assert.equal(r.costKrw.total, 1.1)
  assert.deepEqual(r.seen.sort(), ["m1", "m2", "m3"])
  assert.equal(r.samples.length, 2)
})

test("제목 인용이 원문에 없으면 후보째 버린다(인용 불일치)", async () => {
  const r = await classify(input(), cfg, fake({ quoteFor: { sel: "선정 축하 파티를 엽니다" } }), { mode: "dry" })
  assert.equal(r.outcomes.quote_mismatch, 1)
  assert.equal(r.outcomes.would_create, 1)
})

test("같은 것 찾기 — 있는 연혁 · 판단한 제안은 건너뛰고, 대기 제안은 superseded 로 묶는다", async () => {
  const r = await classify(
    input({
      records: [{ title: "BIO KOREA 혁신상 수상", date: new Date("2026-11-28T00:00:00Z"), kind: "AWARD" }],
      proposals: [{ id: "p-old", status: "pending", title: "경기도경제과학진흥원 지원사업 선정", date: null, kind: "GRANT", proxy: new Date("2026-11-30T00:00:00Z") }],
    }),
    cfg,
    fake(),
    { mode: "on" }
  )
  assert.equal(r.outcomes.dup_record, 1)
  assert.equal(r.outcomes.created, 1)
  assert.deepEqual(r.actions[0].supersede, ["p-old"])
  assert.equal(r.superseded, 1)
  const d = await classify(
    input({ proposals: [{ id: "p-r", status: "rejected", title: "BIO KOREA 혁신상 수상", date: new Date("2026-11-28T00:00:00Z"), kind: "AWARD", proxy: null }] }),
    cfg,
    fake(),
    { mode: "dry" }
  )
  assert.equal(d.outcomes.dup_decided, 1)
})

test("하루 상한 — 오늘 만든 수를 빼고 남은 만큼만, 나머지는 capped", async () => {
  const r = await classify(input({ todayCreated: 9 }), cfg, fake(), { mode: "on" })
  assert.equal(r.outcomes.created, 1)
  assert.equal(r.outcomes.capped, 1)
  assert.equal(r.actions.length, 1)
})

test("other 는 저장하지 않고 센다 · 잘린 응답은 버린다 · 하루 한도면 멈춘다 · 시간이 지나면 남은 묶음을 본 글에 넣지 않는다", async () => {
  const o = await classify(input(), cfg, fake({ other: true }), { mode: "dry" })
  assert.equal(o.outcomes.other, 1)
  assert.equal(o.actions.length, 2)
  const t = await classify(input(), cfg, fake({ truncatePick: true }), { mode: "dry" })
  assert.equal(t.outcomes.truncated, 1)
  assert.equal(t.actions.length, 0)
  const stop: Caller = async () => {
    throw new StopRun("Gemini 하루 한도")
  }
  const s = await classify(input(), cfg, stop, { mode: "dry" })
  assert.equal(s.stopped, "Gemini 하루 한도")
  const late = await classify(input(), cfg, fake(), { mode: "dry", deadline: Date.now() - 1 })
  assert.equal(late.stopped, "시간")
  assert.equal(late.calls.pick, 0)
  assert.deepEqual(late.seen, ["m2"])
})

// ─── C1 — 옴니스 1:1 방의 본인 글 ───

test("C1 설정 — 기본은 전사방만, company,omnis 면 옴니스 1:1 까지, 모르는 이름은 버린다", () => {
  assert.deepEqual(classifyConfig({}).sources, ["company"])
  assert.deepEqual(classifySources("company,omnis"), ["company", "omnis"])
  assert.deepEqual(classifySources(" Omnis "), ["company", "omnis"])
  assert.deepEqual(classifySources("company,dm,group"), ["company"])
  assert.deepEqual(classifySources(""), ["company"])
})

test("C1 — 옴니스 1:1 방 글로 만든 제안은 그 방 범위만, 늘 사람이 본다(needsWiden)", async () => {
  const dm = { id: "dm-1", kind: "OMNIS_DM" }
  const inDm = (m: ClassifyMsg): ClassifyMsg => ({ ...m, room: dm })
  const base = input()
  const r = await classify({ ...base, msgs: base.msgs.map(inDm) }, cfg, fake(), { mode: "dry" })
  assert.equal(r.actions.length, 2)
  for (const a of r.actions) assert.ok(a.evidence.every((e) => e.visibility.includes("room:dm-1")), a.title)
  assert.ok(r.samples.every((s) => s.needsWiden === true && s.visibility?.includes("room:dm-1")))
  // 전사방 글은 지금과 같다 — 범위 internal, needsWiden 아님
  const c = await classify(input(), cfg, fake(), { mode: "dry" })
  assert.ok(c.samples.every((s) => s.needsWiden === false && s.visibility?.join() === "internal"))
})
