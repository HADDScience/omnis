/** 회사 기록 목록 줄마다 근거 번호. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { attachRowSources, rowIdsOf, type RowEvidence } from "./row-sources"
import type { AskSource } from "@/lib/omnis-ask"

const TEXT = [
  "연혁·실적 3건",
  "- 2026.03 · [정부과제] 과제 A · 기관 · id rec-aaaaaa",
  "- 2026.05 · [정부과제] 과제 B · id rec-bbbbbb",
  "- 2026.07 · [정부과제] 과제 C · id rec-cccccc",
].join("\n")

test("줄 끝 id 를 읽는다 — 머리 줄 · 하위 줄은 건너뛴다", () => {
  assert.deepEqual(rowIdsOf(TEXT), ["rec-aaaaaa", "rec-bbbbbb", "rec-cccccc"])
  assert.deepEqual(rowIdsOf("국가과제 결정 1건\n\n# 준비 1\n- 결정 · 마감 2026-12-20 · id 0b6c1d2e-aaaa\n  - 메모: id 없는 줄"), ["0b6c1d2e-aaaa"])
})

test("줄마다 번호 — 원래 채팅 글이 있으면 그 글, 없으면 그 기록 상세(OBJECT). id 는 남긴다", () => {
  const before: AskSource[] = [{ id: "chunk-1", source: "TASK", sourceId: "t1", title: "업무", sourceLabel: "업무", similarity: 80 }]
  const found = new Map<string, RowEvidence>([
    ["rec-aaaaaa", { messageId: "msg-1", title: "과제 A" }],
    ["rec-bbbbbb", { messageId: null, title: "과제 B" }],
  ])
  const r = attachRowSources("list_company_records", TEXT, before, found)
  const lines = r.text.split("\n")
  assert.equal(lines[1], "- 2026.03 · [정부과제] 과제 A · 기관 [2] · id rec-aaaaaa")
  assert.equal(lines[2], "- 2026.05 · [정부과제] 과제 B [3] · id rec-bbbbbb")
  // 표에 없는 id(지워짐)는 번호 없이 그대로
  assert.equal(lines[3], "- 2026.07 · [정부과제] 과제 C · id rec-cccccc")
  assert.equal(r.sources.length, 3)
  assert.deepEqual(r.sources[1], { id: "row:record:rec-aaaaaa", source: "CHAT_MESSAGE", sourceId: "msg-1", title: "과제 A", sourceLabel: "채팅", similarity: 100 })
  assert.deepEqual(r.sources[2], { id: "row:record:rec-bbbbbb", source: "OBJECT", sourceId: "record:rec-bbbbbb", title: "과제 B", sourceLabel: "연혁·실적", similarity: 100 })
  // 앞 목록은 건드리지 않는다
  assert.equal(before.length, 1)
})

test("같은 기록을 다시 부르면 같은 번호를 다시 쓴다", () => {
  const found = new Map<string, RowEvidence>([["rec-aaaaaa", { messageId: null, title: "과제 A" }]])
  const one = attachRowSources("list_company_records", TEXT, [], found)
  const two = attachRowSources("list_company_records", TEXT, one.sources, found)
  assert.equal(two.sources.length, 1)
  assert.match(two.text, /과제 A · 기관 \[1\] · id rec-aaaaaa/)
})

test("거부 — 줄마다 번호를 다는 도구가 아니면 그대로", () => {
  const found = new Map<string, RowEvidence>([["rec-aaaaaa", { messageId: null, title: "과제 A" }]])
  const r = attachRowSources("list_tasks", TEXT, [], found)
  assert.equal(r.text, TEXT)
  assert.equal(r.sources.length, 0)
})
