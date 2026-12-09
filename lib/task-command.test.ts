import { test } from "node:test"
import assert from "node:assert/strict"
import { format } from "date-fns"
import { composeTaskCommand, deadlineToken, whatFromDraft } from "./task-command"
import { parseSlashTask, resolveDeadline } from "../components/chat/slash-command-parser"

test("폼 → /업무 글 — /업무 해석이 담당 · 마감 · 할 일을 그대로 읽는다", () => {
  const raw = composeTaskCommand({ what: "판넬 최종본 정리", owners: ["사원1"], deadline: { word: "내일" } })
  assert.equal(raw, "/업무 @사원1 내일까지 판넬 최종본 정리")
  const p = parseSlashTask(raw)!
  assert.equal(p.ownerName, "사원1")
  assert.equal(p.title, "판넬 최종본 정리")
  assert.equal(p.deadlineLabel, "내일")
  assert.equal(format(p.deadline!, "yyyy-MM-dd"), format(resolveDeadline("내일")!, "yyyy-MM-dd"))
})

test("마감 낱말 · 날짜 모두 /업무 해석의 마감으로 읽힌다", () => {
  for (const word of ["오늘", "내일", "이번 주", "다음 주", "이번 달"] as const) {
    const p = parseSlashTask(composeTaskCommand({ what: "보고서", owners: ["팀장"], deadline: { word } }))!
    assert.ok(p.deadline, word)
    assert.equal(p.title, "보고서", word)
  }
  const p = parseSlashTask(composeTaskCommand({ what: "보고서", owners: ["팀장"], deadline: { date: "2026-12-24" } }))!
  assert.equal(format(p.deadline!, "yyyy-MM-dd"), "2026-12-24")
  assert.equal(deadlineToken({ date: "12/24" }), null)
  assert.equal(deadlineToken(null), null)
})

test("할 일 속 「내일」 보다 고른 마감이 먼저 읽힌다", () => {
  const p = parseSlashTask(composeTaskCommand({ what: "내일 회의 자료 준비", owners: ["팀장"], deadline: { word: "이번 주" } }))!
  assert.equal(p.deadlineLabel, "이번 주")
  assert.equal(p.title, "내일 회의 자료 준비")
})

test("여러 담당 · 결과물 · 거래처 · 관련 업무 — 첫 담당만 해석이 읽고 나머지는 글에 남는다(직접 쓸 때와 같다)", () => {
  const raw = composeTaskCommand({
    what: "  견적서\n 보내기 ",
    owners: ["사원1", "사원 2"],
    deadline: null,
    result: "견적서 PDF",
    client: "시험기관",
    relatedSlug: "견적-정리",
  })
  assert.equal(raw, "/업무 @사원1 @사원2 견적서 보내기 결과물: 견적서 PDF 거래처: 시험기관 #견적-정리")
  const p = parseSlashTask(raw)!
  assert.equal(p.ownerName, "사원1")
  assert.equal(p.deadline, null)
  assert.equal(p.projectName, "견적-정리")
  assert.equal(p.title, "@사원2 견적서 보내기 결과물: 견적서 PDF 거래처: 시험기관")
})

test("입력창에 쓰던 글을 「무엇을」 로 — 앞의 /업무 는 뗀다", () => {
  assert.equal(whatFromDraft("/업무 보고서"), "보고서")
  assert.equal(whatFromDraft("  보고서 "), "보고서")
  assert.equal(whatFromDraft("/업무"), "")
  assert.equal(whatFromDraft("/업무보고"), "/업무보고")
})

test("슬래시 명령 자리표시 — 「/명령 」 뿐일 때만, 한 글자라도 치면 없다", async () => {
  const { slashArgGhost } = await import("../components/chat/slash-command-parser")
  assert.equal(slashArgGhost("/업무 "), "<업무 내용>")
  assert.equal(slashArgGhost("/회의록 "), "<기록할 내용>")
  assert.equal(slashArgGhost("/업무 보"), null)
  assert.equal(slashArgGhost("/업무"), null)
  assert.equal(slashArgGhost("/없는명령 "), null)
  assert.equal(slashArgGhost("안녕 /업무 "), null)
  // 그 입력창에서 쓸 수 없는 명령은 자리표시도 없다
  assert.equal(slashArgGhost("/회의록 ", (n) => n !== "/회의록"), null)
})
