/** 확인 카드를 글로 정하기 · 쓰겠다고만 한 답. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { alreadyNudged, calledWriteTool, chatDecision, writePromise, writePromiseNudge } from "./chat-approval"

test("승인: 짧게 확정하는 글", () => {
  for (const t of [
    "네, 진행해줘", "네 진행해 주세요", "그거 해", "응 해", "ㅇㅇ 진행", "진행해", "진행 ㄱㄱ", "오케이 진행",
    "좋아요 진행해 주세요", "그래 그렇게 해", "네 그거 진행해 주세요", "승인", "진행 부탁드립니다", "OK 진행해!", "응 해줘~", "해 주세요.",
  ]) {
    assert.equal(chatDecision(t), "approve", t)
  }
})

test("거절: 아니 · 취소 · 하지 마", () => {
  for (const t of ["아니", "아니요", "아뇨, 취소해 주세요", "취소", "하지 마", "그거 하지 마세요", "ㄴㄴ", "그만해", "아니 하지마"]) {
    assert.equal(chatDecision(t), "reject", t)
  }
})

test("애매하면 판정하지 않는다 — 승인으로 보지 않는다", () => {
  for (const t of [
    // 대답만 — 「카드 볼게요」 일 수도 있다
    "네", "응", "ㅇㅇ", "좋아요", "알겠어요",
    // 다른 말이 섞였다
    "응 근데 3번은 빼고 해", "아니 그거 해", "네 진행하되 출원일만", "진행해 그리고 상표도 봐줘",
    // 묻는 말
    "진행해?", "그거 해도 돼?",
    // 새 질문
    "출원번호에 맞춰서 출원일 입력해놔", "직접 검수하면서 적어줘", "다른 건 어떻게 돼가",
    // 부정이 섞인 승인 동작
    "안 해", "하지 말고 진행",
    // 빈 글 · 긴 글
    "", "   ", "네 진행해 주세요 진행해 주세요 진행해 주세요",
  ]) {
    assert.equal(chatDecision(t), null, JSON.stringify(t))
  }
})

test("쓰겠다고 하는 답을 잡는다", () => {
  for (const [t, hit] of [
    ["확인했습니다. 직접 검수하면서 적겠습니다.", "적겠습니다"],
    ["출원일을 넣겠습니다", "넣겠습니다"],
    ["9건 모두 반영하겠습니다.", "반영하겠습니다"],
    ["오타는 제가 수정하겠습니다", "수정하겠습니다"],
    ["바로 입력할게요", "입력할게요"],
    ["업무 카드에 넣어 두겠습니다", "넣어 두겠습니다"],
    ["이력에 반영해 두겠습니다", "반영해 두겠"],
    ["제가 고칠게요", "고칠게요"],
  ] as const) {
    assert.equal(writePromise(t), hit, t)
  }
})

test("쓰겠다는 말이 아니면 잡지 않는다", () => {
  for (const t of [
    "출원일 9건을 정리했습니다. 카드에서 확인해 주세요.",
    "확인하겠습니다",
    "찾아보겠습니다",
    "웍스 캘린더에 직접 등록해 주세요",
    "수정하지 않겠습니다",
    "출원일을 넣을까요?",
    "관련 내용을 찾지 못했습니다.",
  ]) {
    assert.equal(writePromise(t), null, t)
  }
})

const isWrite = (n: string) => ["correct_ip", "create_task"].includes(n)

test("쓰기 도구를 불렀는지는 이 실행의 assistant 도구 호출로 본다", () => {
  const read = [
    { role: "user", content: "출원일 넣어줘" },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "a", toolName: "list_ip", input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "a", toolName: "list_ip", output: "…" }] },
    { role: "assistant", content: [{ type: "text", text: "직접 검수하면서 적겠습니다." }] },
  ]
  assert.equal(calledWriteTool(read, isWrite), false)
  const wrote = [...read, { role: "assistant", content: [{ type: "tool-call", toolCallId: "b", toolName: "correct_ip", input: {} }] }]
  assert.equal(calledWriteTool(wrote, isWrite), true)
  // 앞 대화가 글로만 남은 「correct_ip」 는 호출이 아니다
  assert.equal(calledWriteTool([{ role: "assistant", content: "correct_ip 로 고쳤습니다" }], isWrite), false)
})

test("점검 글은 한 번만 — 붙인 뒤에는 alreadyNudged", () => {
  const msgs: { role: string; content: unknown }[] = [{ role: "user", content: "출원일 넣어줘" }]
  assert.equal(alreadyNudged(msgs), false)
  msgs.push(writePromiseNudge("적겠습니다"))
  assert.equal(alreadyNudged(msgs), true)
})
