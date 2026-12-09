/** 옴니스 1:1 방 문맥. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import {
  buildOmnisContext, buildOmnisHistory, kstLabel,
  HISTORY_ANSWER_MAX_CHARS, HISTORY_ANSWER_SHORT_CHARS, HISTORY_MAX_CHARS, HISTORY_USER_MESSAGE_MAX_CHARS,
} from "./omnis-history"

const q = (content: string, at?: Date) => ({ fromOmnis: false, content, at })
const a = (content: string, at?: Date) => ({ fromOmnis: true, content, at })
const alternates = (turns: { role: string }[]) => turns.every((t, i) => i === 0 || t.role !== turns[i - 1].role)

test("빈 방은 빈 문맥", () => {
  assert.deepEqual(buildOmnisHistory([]), [])
  const ctx = buildOmnisContext([])
  assert.equal(ctx.note, null)
  assert.equal(ctx.pending, null)
})

test("질문 · 답 왕복을 그대로 옮긴다", () => {
  assert.deepEqual(buildOmnisHistory([q("지연 업무 알려줘"), a("3건입니다.")]), [
    { role: "user", text: "지연 업무 알려줘" },
    { role: "model", text: "3건입니다." },
  ])
})

test("답의 각주 번호는 지운다 — 그때의 검색 결과를 가리킨다", () => {
  const [, model] = buildOmnisHistory([q("견적?"), a("A사 견적은 120만 원입니다 [1, 3]. 발송은 끝났습니다 [2].")])
  assert.equal(model.text, "A사 견적은 120만 원입니다. 발송은 끝났습니다.")
})

test("답을 못 받은 끝의 글 — 질문 경로 턴에서는 빠지고, 에이전트 문맥에서는 pending 으로 남는다", () => {
  const msgs = [q("첫 질문"), a("첫 답"), q("실패한 질문"), q("이어 보낸 원문")]
  const turns = buildOmnisHistory(msgs)
  assert.equal(turns.at(-1)?.role, "model")
  assert.equal(turns.length, 2)
  const ctx = buildOmnisContext(msgs)
  assert.equal(ctx.pending, "실패한 질문\n\n이어 보낸 원문")
})

test("같은 쪽 글이 이어지면 한 턴으로 합친다", () => {
  const turns = buildOmnisHistory([q("하나"), q("둘"), a("답")])
  assert.deepEqual(turns, [
    { role: "user", text: "하나\n\n둘" },
    { role: "model", text: "답" },
  ])
})

test("옴니스 글로 시작하면 버린다 — 문맥은 user 로 시작한다", () => {
  const turns = buildOmnisHistory([a("고아 답"), q("질문"), a("답")])
  assert.equal(turns[0].role, "user")
  assert.equal(turns.length, 2)
})

// 2026-12-09 운영 신고 재현 — 강의 내용을 짧은 글 29개로 나눠 보내고(사용자 글 합 2,434자 · 옴니스 답 합 5,519자)
// 마지막에 「한꺼번에 워드로 정리」. 옛 상한(최근 20개 글)은 앞 19개 사용자 글을 문맥에서 뺐다.
test("재현: 짧은 글 29개로 나눠 보낸 강의 — 사용자 글이 하나도 빠지지 않는다", () => {
  const start = Date.UTC(2026, 11, 9, 1, 37)
  const msgs = Array.from({ length: 28 }, (_, i) => [
    q(`강의 메모 ${i + 1} ${"가".repeat(80)}`, new Date(start + i * 600_000)),
    a(`받았습니다 ${i + 1} ${"나".repeat(190)}`, new Date(start + i * 600_000 + 10_000)),
  ]).flat()
  const ctx = buildOmnisContext(msgs)
  const text = ctx.turns.map((t) => t.text).join("\n")
  for (let i = 1; i <= 28; i++) assert.ok(text.includes(`강의 메모 ${i} `), `강의 메모 ${i} 가 빠졌다`)
  assert.equal(ctx.stats.droppedUserMessages, 0)
  assert.equal(ctx.note, null, "빠진 것이 없으면 안내도 없다")
  assert.ok(alternates(ctx.turns))
})

test("붙여 넣은 긴 원문(사용자 글)은 통째로 남는다 — 옴니스 답만 길이 상한", () => {
  const lecture = "강".repeat(15_000)
  const [user, model] = buildOmnisHistory([q(lecture), a("답".repeat(HISTORY_ANSWER_MAX_CHARS + 500))])
  assert.equal(user.text, lecture)
  assert.ok(model.text.length < HISTORY_ANSWER_MAX_CHARS + 20)
  assert.ok(model.text.endsWith("…(이하 생략)"))
  const [huge] = buildOmnisHistory([q("강".repeat(HISTORY_USER_MESSAGE_MAX_CHARS + 10)), a("ok")])
  assert.ok(huge.text.endsWith("…(이하 생략)"))
})

test("예산을 넘으면 오래된 옴니스 답부터 줄이고, 사용자 글은 남긴다", () => {
  const user = "사".repeat(1_000)
  const answer = "옴".repeat(2_500)
  // 사용자 20 × 1,000 + 답 20 × 2,500 = 70,000 > 40,000
  const msgs = Array.from({ length: 20 }, (_, i) => [q(`U${i} ${user}`), a(`A${i} ${answer}`)]).flat()
  const ctx = buildOmnisContext(msgs)
  assert.ok(ctx.stats.chars <= HISTORY_MAX_CHARS, `chars ${ctx.stats.chars}`)
  assert.equal(ctx.stats.droppedUserMessages, 0)
  assert.equal(ctx.stats.droppedAnswers, 0)
  assert.ok(ctx.stats.shortenedAnswers > 0)
  const text = ctx.turns.map((t) => t.text).join("\n")
  for (let i = 0; i < 20; i++) assert.ok(text.includes(`U${i} `), `U${i}`)
  // 최근 답은 그대로, 가장 오래된 답이 줄었다
  assert.ok(ctx.turns.at(-1)!.text.startsWith("A19") && !ctx.turns.at(-1)!.text.includes("옴니스 답 줄임"))
  assert.ok(ctx.turns[1].text.length <= HISTORY_ANSWER_SHORT_CHARS + 20)
  assert.match(ctx.note ?? "", /앞부분만 남겼습니다/)
  assert.doesNotMatch(ctx.note ?? "", /사용자가 보낸 앞 글/)
})

test("사용자 글만으로 예산을 넘으면 오래된 글부터 빼고, 빠진 개수 · 시각을 안내한다", () => {
  const start = Date.UTC(2026, 11, 9, 4, 0) // 서울 13:00
  const msgs = Array.from({ length: 6 }, (_, i) => [
    q(`U${i} ${"사".repeat(9_000)}`, new Date(start + i * 60_000)),
    a(`A${i} 받았습니다`, new Date(start + i * 60_000 + 5_000)),
  ]).flat()
  const ctx = buildOmnisContext(msgs)
  assert.ok(ctx.stats.chars <= HISTORY_MAX_CHARS)
  assert.equal(ctx.stats.droppedUserMessages, 2)
  assert.equal(ctx.turns[0].role, "user")
  assert.ok(ctx.turns[0].text.startsWith("U2 "))
  assert.ok(alternates(ctx.turns))
  assert.match(ctx.note!, /사용자가 보낸 앞 글 2개 \(2026-12-09 13:00 ~ 2026-12-09 13:01\)/)
  assert.match(ctx.note!, /read_conversation/)
  assert.match(ctx.note!, /다시 보내 달라고 하지 마세요/)
})

test("DB 에서 읽은 글이 상한만큼 찼으면 더 앞 글이 있다고 알린다", () => {
  const ctx = buildOmnisContext([q("질문"), a("답")], { hasOlder: true })
  assert.match(ctx.note!, /앞선 글이 이 대화방에 더 있습니다/)
})

test("질문 경로 턴에는 안내가 첫 user 턴 앞에 붙되, 없는 도구 이름은 말하지 않는다", () => {
  const msgs = Array.from({ length: 6 }, (_, i) => [q(`U${i} ${"사".repeat(9_000)}`), a(`A${i}`)]).flat()
  const turns = buildOmnisHistory(msgs)
  assert.ok(turns[0].text.startsWith("[대화 문맥 안내"))
  assert.doesNotMatch(turns[0].text, /read_conversation/)
  assert.ok(alternates(turns))
})

test("kstLabel 은 서울 시각", () => {
  assert.equal(kstLabel(new Date("2026-12-09T07:02:49Z")), "2026-12-09 16:02")
})
