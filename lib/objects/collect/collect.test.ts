// 옴니스 코어 글마다 처리(C2). 실행: pnpm test:unit — DB 없이. DB 를 쓰는 길은 tests/feature/collect-message.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { classifyConfig } from "../classify/config"
import { dropReason, type ClassifyMsg } from "../classify/filter"
import { classify, type Caller } from "../classify/pipeline"
import { collectPickRule, isResultNotice, messageLines, pickPrefix, pickPrompt } from "../classify/prompts"
import type { ClassifyInput } from "../classify/source"
import { recordType } from "../types/record"
import { COLLECT_LIMIT_MS, CONTEXT, collectMode } from "./config"
import { isNotice, pickContext } from "./context"

const company = { id: "company", kind: "COMPANY" }
const at = (s: string) => new Date(`2026-11-${s}:00+09:00`)
const msg = (id: string, content: string, when: string, room = company, task: string | null = null): ClassifyMsg => ({ id, at: at(when), author: "가나다", content, task, room })

// 재현 보고서 §5 — 공지 한 글 + 짧은 대답
const NOTICE = msg("n1", "[재공지_필수참여(11/25, 12/02, 12/09)] 시험대학교 창업센터 글로벌 진출 전략 포럼 참석 신청 바랍니다", "24T10:00")
const REPLY = msg("r1", "오늘까지 참석신청 요청받아서 3회 방문하겠습니다.", "24T15:00", company, "창업센터 포럼")
const SHORT = msg("r2", "흐미;;; 네네", "24T15:05", company, "창업센터 포럼")

test("스위치 — 기본 off, dry · on 만 받는다. 한도 40초 · 맥락 상한", () => {
  assert.equal(collectMode(undefined), "off")
  assert.equal(collectMode(""), "off")
  assert.equal(collectMode("DRY"), "dry")
  assert.equal(collectMode("on"), "on")
  assert.equal(collectMode("yes"), "off")
  assert.equal(COLLECT_LIMIT_MS, 40_000)
  assert.deepEqual([CONTEXT.days, CONTEXT.total], [2, 10])
})

test("공지 — 머리말 [공지] · [안내] · [재공지_…] · 「공지:」 만, 본문에 공지라는 말이 있는 대답은 아니다", () => {
  for (const t of [NOTICE.content, "[안내] 5분 발표+5분 질의응답 (11:20-11:30, 시험센터 7층) 20분전 대기입니다!", "공지: 내일 회의는 10시", "【알림】 서버 점검", "공지드립니다 내일 휴무"])
    assert.equal(isNotice(t), true, t)
  for (const t of [REPLY.content, "안내해 주신 대로 하겠습니다", "공지 보고 신청했어요", "네 도착해서 8층으로 갑니다"]) assert.equal(isNotice(t), false, t)
})

test("맥락 고르기 — 같은 업무 > 공지 > 같은 방, 상한 · 2일 · 이번 글 앞 글만 · 한 번씩 · 시간 순", () => {
  const target = msg("t", "참석했습니다 다녀왔어요", "26T12:00", company, "포럼")
  const thread = [msg("a1", "업무 글 1", "26T09:00", company, "포럼"), msg("a2", "업무 글 2", "26T10:00", company, "포럼"), msg("late", "뒤 글", "26T13:00", company, "포럼")]
  const notices = [msg("n-old", "[공지] 사흘 전 공지", "23T09:00"), msg("n-ok", "[공지] 어제 공지", "25T09:00"), msg("n-no", "그냥 글 공지라는 말", "25T10:00")]
  const room = [msg("a2", "업무 글 2", "26T10:00", company, "포럼"), msg("b1", "방 글", "26T11:00")]
  const got = pickContext(target, { thread, notices, room })
  assert.deepEqual(got.map((m) => m.id), ["n-ok", "a1", "a2", "b1"])
  // 합계 상한 — 업무 글이 먼저 찬다
  const tight = pickContext(target, { thread, notices, room }, { days: 2, thread: 5, notices: 3, room: 5, total: 2 })
  assert.deepEqual(tight.map((m) => m.id), ["a1", "a2"])
  assert.deepEqual(pickContext(target, { thread: [], notices: [], room: [] }), [])
})

test("짧은 대답 — 맥락이 있으면 거르지 않고, 시스템 글 · 본 글 · 근거로 쓴 글은 그대로 뺀다", () => {
  const base = { minChars: 20, used: new Set<string>(), seen: new Set<string>() }
  assert.equal(dropReason(SHORT, base), "short")
  assert.equal(dropReason(SHORT, { ...base, keepShort: true }), null)
  assert.equal(dropReason(msg("x", "넵 확인했습니다 감사합니다 수고하셨습니다 좋은 하루", "24T15:00"), { ...base, keepShort: true }), null)
  assert.equal(dropReason(msg("s", "__task_created__ 무엇", "24T15:00"), { ...base, keepShort: true }), "system")
  assert.equal(dropReason(SHORT, { ...base, keepShort: true, seen: new Set(["r2"]) }), "seen")
  assert.equal(dropReason(SHORT, { ...base, keepShort: true, used: new Set(["r2"]) }), "used")
  assert.equal(dropReason(msg("e", "👍👍", "24T15:00"), { ...base, keepShort: true }), "short")
})

test("결과 알림 — 미선정 · 완료 · 결과 발표는 결과(새 사실), 날짜를 바꾸는 글은 아니다", () => {
  for (const t of ["아쉽게도 미선정되었습니다", "현장실사 완료했습니다", "1차 결과 발표 났습니다", "최종 선정되었습니다", "포럼 다녀왔습니다"]) assert.equal(isResultNotice(t), true, t)
  for (const t of ["발표 일정이 12/12 로 바뀌었습니다", "신청서 내일까지 마감입니다", "포럼 참석 신청 바랍니다"]) assert.equal(isResultNotice(t), false, t)
  const rule = collectPickRule([2, 3])
  assert.match(rule, /\[2\] · \[3\]/)
  assert.match(rule, /미선정/)
  assert.match(rule, /고치는 글이 아닙니다/)
})

test("사실 뽑기 지시 — 새벽 분류의 프롬프트는 한 글자도 그대로, 글마다 처리만 「이번 글」 을 대화 앞에 더한다", () => {
  const batch = [NOTICE, REPLY]
  assert.equal(pickPrompt([recordType], batch), pickPrefix([recordType]) + messageLines(batch))
  const p = pickPrompt([recordType], batch, collectPickRule([2]))
  assert.ok(p.startsWith(pickPrefix([recordType]).replace(/\n## 대화\n$/, "")))
  assert.ok(p.indexOf("## 이번 글") < p.indexOf("## 대화"))
  assert.ok(p.endsWith(messageLines(batch)))
})

// ─── pipeline — 맥락과 함께 한 글 ───

const input = (msgs: ClassifyMsg[], context: ClassifyMsg[] = []): ClassifyInput => ({
  since: at("20T00:00"),
  until: at("30T00:00"),
  msgs,
  used: new Set(),
  seen: new Set(),
  records: [],
  proposals: [],
  secrets: [],
  todayCreated: 0,
  monthKrw: 0,
  context,
})

/** 공지와 대답이 한 묶음에 있으면 둘을 묶어 후보 하나. contextOnly 면 공지 번호만 낸다 */
function fake(opts: { contextOnly?: boolean } = {}): Caller & { prompts: string[] } {
  const prompts: string[] = []
  const f = (async (stage, prompt) => {
    prompts.push(prompt)
    const base = { finishReason: "STOP", inputTokens: 10, outputTokens: 5, costKrw: 0.1 }
    const lines = prompt.split("## 대화\n")[1].split("\n## 칸")[0].split("\n")
    const no = (needle: string) => lines.findIndex((l) => l.includes(needle)) + 1
    const n = no("글로벌 진출 전략 포럼")
    const r = no("3회 방문하겠습니다")
    if (stage === "pick") {
      const ids = opts.contextOnly ? [n] : [n, r].filter((x) => x > 0)
      return { ...base, text: JSON.stringify({ candidates: n > 0 ? [{ reason: "참석", typeKey: "record", op: "create", messageIds: ids, title: "글로벌 진출 전략 포럼 참석", confidence: 0.8 }] : [] }) }
    }
    return {
      ...base,
      text: JSON.stringify({
        grade: "general",
        confidential: false,
        reason: "참석",
        fields: { title: { value: "시험대학교 창업센터 글로벌 진출 전략 포럼 참석", n, quote: "글로벌 진출 전략 포럼" }, kind: { value: "FORUM", n, quote: "포럼" }, starts_on: { value: "2026-11-25", n, quote: "11/25" } },
      }),
    }
  }) as Caller & { prompts: string[] }
  f.prompts = prompts
  return f
}

const cfg = { ...classifyConfig({}), mode: "dry" as const }

test("맥락 — 공지 + 대답을 한 묶음으로 읽어 사실을 낸다. 본 글은 이번 글만", async () => {
  const f = fake()
  const r = await classify(input([REPLY], [NOTICE]), cfg, f, { mode: "dry" })
  assert.equal(r.messages, 1)
  assert.equal(r.kept, 1)
  assert.equal(r.outcomes.would_create, 1)
  assert.deepEqual(r.seen, ["r1"])
  const pick = f.prompts[0]
  assert.match(pick, /## 이번 글\n- 이번에 처리할 글은 \[2\] 입니다/)
  // 공지(앞 글)가 [1], 대답이 [2] — 시간 순
  assert.ok(pick.indexOf("글로벌 진출 전략 포럼") < pick.indexOf("3회 방문하겠습니다"))
  // 근거는 공지에서도 나올 수 있다(전사방이라 범위는 internal)
  assert.ok(r.actions[0].evidence.some((e) => e.sourceId === "n1"))
})

test("맥락 — 짧은 대답만 와도 맥락이 있으면 모델에 보내고, 맥락이 없으면 지금처럼 거른다", async () => {
  const withCtx = await classify(input([SHORT], [NOTICE, REPLY]), cfg, fake(), { mode: "dry" })
  assert.equal(withCtx.kept, 1)
  assert.equal(withCtx.calls.pick, 1)
  const without = await classify(input([SHORT]), cfg, fake(), { mode: "dry" })
  assert.equal(without.kept, 0)
  assert.equal(without.calls.pick, 0)
  assert.deepEqual(without.seen, ["r2"])
})

test("맥락 — 앞 글만으로 낸 후보는 버린다(context_only, 그 글은 이미 처리했다)", async () => {
  const r = await classify(input([REPLY], [NOTICE]), cfg, fake({ contextOnly: true }), { mode: "dry" })
  assert.equal(r.outcomes.context_only, 1)
  assert.equal(r.actions.length, 0)
  assert.equal(r.calls.fill, 0)
})

test("맥락이 없으면 새벽 분류와 같다 — 방 · 날짜별 묶음, 지시 그대로", async () => {
  const f = fake()
  await classify(input([NOTICE, REPLY]), cfg, f, { mode: "dry" })
  assert.ok(!f.prompts[0].includes("## 이번 글"))
})
