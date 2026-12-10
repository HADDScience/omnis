/**
 * 「개발자에게 전달하겠다」 고만 하고 기능 요청 도구를 부르지 않은 답(2026-12-10 노혜린 요청 8f15fec6). 실행: pnpm test:unit
 * 판정 · 요청 번호 · 프롬프트 · 도구 설명이 같이 빠지지 않게 묶어 둔다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  alreadyNudged, calledWriteTool, FORWARD_TOOLS, forwardedNumbers, forwardPromise, forwardPromiseNudge, missingNumbersLine,
  NOTHING_FORWARDED_NOTE, writePromise,
} from "./chat-approval"
import { featureNoText, featureRequestNo } from "@/lib/feature-requests-shared"
import { agentInstructions } from "./prompt"

test("전달 약속 — 말로만 넘기겠다는 꼴을 잡는다", () => {
  for (const t of [
    "이 기능은 아직 없어 개발자에게 전달하겠습니다.",
    "개발자에게 요청을 전달할까요?",
    "개발팀에 전달해 드릴게요.",
    "개발 담당자께 요청드리겠습니다.",
    "개발자분들께 건의해 두겠습니다",
    "기능 요청을 남겨 두겠습니다.",
    "개발자에게 이 문제도 함께 보고했습니다.",
  ]) {
    assert.ok(forwardPromise(t), t)
  }
})

test("거부 — 개발자 얘기가 없거나 넘기는 동작이 아니면 잡지 않는다", () => {
  for (const t of [
    "회의록으로 정리했습니다.",
    "개발 일정은 다음 주입니다.",
    "개발자가 만든 화면에서 직접 등록하실 수 있어요.",
    "요청하신 내용을 찾아봤습니다.",
  ]) {
    assert.equal(forwardPromise(t), null, t)
  }
})

const call = (toolName: string) => ({ role: "assistant", content: [{ type: "tool-call", toolCallId: "c1", toolName, input: {} }] })
const result = (text: string) => ({ role: "tool", content: [{ type: "tool-result", toolCallId: "c1", toolName: "request_feature", output: { type: "text", value: text } }] })

test("도구를 불렀는지 — request_feature · send_feedback 만 전달로 본다", () => {
  assert.deepEqual([...FORWARD_TOOLS].sort(), ["request_feature", "send_feedback"])
  const isForward = (n: string) => FORWARD_TOOLS.includes(n)
  assert.equal(calledWriteTool([call("request_feature")], isForward), true)
  assert.equal(calledWriteTool([call("send_feedback")], isForward), true)
  // 다른 쓰기(회의록 · 업무)는 전달이 아니다
  assert.equal(calledWriteTool([call("create_meeting_note")], isForward), false)
})

test("한 번 더 돌릴 점검 글 — 도구 이름 · 카드가 물음이라는 것 · 같은 머리(한 번만)", () => {
  const n = forwardPromiseNudge("개발자에게 전달하겠습니다")
  assert.match(n.content, /request_feature/)
  assert.match(n.content, /send_feedback/)
  assert.match(n.content, /확인 카드/)
  assert.equal(alreadyNudged([n]), true)
  assert.match(NOTHING_FORWARDED_NOTE, /전달된 요청은 없습니다/)
  // 전달 약속은 쓰기 약속과 별개로 잡는다 — 「전달하겠습니다」 는 쓰기 어간이 아니다
  assert.equal(writePromise("개발자에게 전달하겠습니다."), null)
})

test("요청 번호 — 도구 결과의 번호를 모으고, 답에 빠진 것만 붙인다", () => {
  const id = "8f15fec6-582b-44f5-8256-f08a718e0ae0"
  assert.equal(featureRequestNo(id), "8f15fec6")
  assert.equal(featureNoText(id), "요청 번호 8f15fec6")
  const msgs = [{ role: "user", content: "요청 번호 deadbeef 는 사용자가 쓴 글" }, call("request_feature"), result(`개발자에게 기능 요청을 전달했습니다. ${featureNoText(id)}.`)]
  // 사용자 글 · 모델 글의 번호는 전달된 것이 아니다 — 도구 결과만 센다
  assert.deepEqual(forwardedNumbers(msgs), ["8f15fec6"])
  assert.equal(missingNumbersLine("전달했습니다.", ["8f15fec6"]), "요청 번호: 8f15fec6")
  assert.equal(missingNumbersLine("전달했습니다 — 요청 번호 8f15fec6", ["8f15fec6"]), "")
  assert.equal(missingNumbersLine("답", []), "")
})

test("프롬프트 — 글로 묻지 말고 도구를 부르고, 번호를 답에 적는다", () => {
  const p = agentInstructions({ today: "2026-12-10(목)", userName: "예시 사용자" })
  assert.match(p, /「개발자에게 전달할까요\?」 를 글로 묻지 마세요/)
  assert.match(p, /반드시 request_feature\(없는 기능\) 또는 send_feedback/)
  assert.match(p, /요청 번호/)
})

test("도구 설명 — request_feature · send_feedback 둘 다 말만 하지 말고 부르라 · 번호를 적으라", async () => {
  const { OUTPUT_TOOL_SPECS } = await import("./outputs")
  const { ADMIN_TOOLS } = await import("@/lib/tools/defs-admin")
  const rf = OUTPUT_TOOL_SPECS.find((s) => s.name === "request_feature")!.description
  const sf = (ADMIN_TOOLS as readonly { name: string; description: string }[]).find((t) => t.name === "send_feedback")!.description
  for (const d of [rf, sf]) {
    assert.match(d, /요청 번호/)
    assert.match(d, /부른다/)
  }
})
