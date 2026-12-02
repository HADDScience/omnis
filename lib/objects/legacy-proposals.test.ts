// 옛 제안 → Proposal 변환(P7 이전) — 같은 id · legacyRef · 근거 · 낡은 카드 제안
import assert from "node:assert/strict"
import { test } from "node:test"
import { cardToProposal, legacyEvidence, legacyMessageIds, recordToProposal, type LegacyCardRow, type LegacyRecordRow, type SourceMessage } from "./legacy-proposals"

const NOW = new Date("2026-12-02T00:00:00Z")
const msgs = new Map<string, SourceMessage>([
  ["m1", { id: "m1", content: "MOU 체결 사진 올립니다. 협력사A와 업무협약을 맺었습니다", deleted: false, room: { id: "c", kind: "COMPANY" } }],
  ["m2", { id: "m2", content: "(고친 글) 협약식은 다음 주로 미뤄졌습니다", deleted: false, room: { id: "c", kind: "COMPANY" } }],
  ["m3", { id: "m3", content: "지운 글", deleted: true, room: { id: "c", kind: "COMPANY" } }],
  ["m4", { id: "m4", content: "옴니스 방에서 고른 글: 학회 포스터 발표 확정", deleted: false, room: { id: "o1", kind: "OMNIS" } }],
])

const REFS = [
  { kind: "task", id: "t1", label: "업무" },
  { kind: "message", id: "m1", label: "정 2026-08-18", at: "2026-08-18", quote: "MOU 체결 사진 올립니다. 협력사A와 업무협약을 맺었습니다" },
  { kind: "message", id: "m2", label: "정 2026-08-19", at: "2026-08-19", quote: "협약식은 이번 주 금요일입니다" },
  { kind: "message", id: "m3", label: "정 2026-08-20", at: "2026-08-20", quote: "지운 글" },
  { kind: "message", id: "gone", label: "?", quote: "없는 글" },
]

test("근거 — 업무 전체 · 다시 찾은 인용(위치) · 못 찾은 인용(위치 없음) · 지워진 글(goneAt)", () => {
  const ev = legacyEvidence(REFS, msgs, NOW)
  assert.equal(ev.drafts.length, 5)
  assert.deepEqual(ev.drafts.map((d) => d.sourceKind), ["task", "chat_message", "chat_message", "chat_message", "chat_message"])
  const [, found, missed, deleted, missing] = ev.drafts
  assert.equal(found.spanStart, 0)
  assert.equal(found.quote, REFS[1].quote)
  assert.equal(missed.spanStart, null)
  assert.equal(missed.quote, "협약식은 이번 주 금요일입니다")
  assert.equal(deleted.goneAt, NOW)
  assert.equal(deleted.quote, null)
  assert.equal(missing.goneAt, NOW)
  assert.equal(ev.quoteMissed, 1)
  assert.equal(ev.gone, 2)
  assert.deepEqual(legacyMessageIds(REFS), ["m1", "m2", "m3", "gone"])
})

test("근거 — 옴니스 방 글은 그 방 참여자 범위가 붙는다", () => {
  const ev = legacyEvidence([{ kind: "message", id: "m4", label: "x", quote: "학회 포스터 발표 확정" }], msgs, NOW)
  assert.deepEqual(ev.drafts[0].visibility, ["internal", "room:o1"])
})

const rec: LegacyRecordRow = {
  id: "11111111-1111-1111-1111-111111111111",
  kind: "MILESTONE",
  grade: "MAJOR",
  confidential: true,
  title: "협력사A 업무협약",
  organizer: "협력사A",
  occurredOn: new Date("2026-08-18T00:00:00Z"),
  periodRaw: null,
  confidence: 0.92,
  reason: "MOU 체결",
  sourceRefs: REFS,
  original: { kind: "MILESTONE", grade: "MAJOR", confidential: false, title: "협력사A MOU", occurredOn: "2026-08-18", organizer: null },
  trigger: "task_done",
  triggerTaskId: "t1",
  createdAt: new Date("2026-08-19T00:00:00Z"),
}

test("연혁 — 같은 id · legacyRef · 만든 때, 값은 옴니스 코어 칸 키, 원안은 옛 원안", () => {
  const p = recordToProposal(rec, legacyEvidence(rec.sourceRefs, msgs, NOW))!
  assert.equal(p.id, rec.id)
  assert.equal(p.legacyRef, `record:${rec.id}`)
  assert.equal(p.createdAt, rec.createdAt)
  assert.equal(p.triggerRef, "task:t1")
  assert.deepEqual(p.payload, { title: "협력사A 업무협약", kind: "milestone", grade: "major", confidential: true, starts_on: "2026-08-18", period_raw: null, organizer: "협력사A" })
  assert.deepEqual(p.original, { title: "협력사A MOU", kind: "milestone", grade: "major", confidential: false, starts_on: "2026-08-18", period_raw: null, organizer: null })
  assert.equal(p.status, undefined)
})

test("근거가 하나도 없으면 옮기지 않는다", () => {
  assert.equal(recordToProposal({ ...rec, sourceRefs: [] }, legacyEvidence([], msgs, NOW)), null)
})

const card: LegacyCardRow = {
  id: "22222222-2222-2222-2222-222222222222",
  cardId: null,
  categoryId: "cat-1",
  title: "제품명 표기 규칙",
  content: { sections: [{ id: "s", type: "text", title: "표기", body: "영문 표기를 하나로 쓴다" }] },
  reason: "업무에서 표기를 정했다",
  sourceRefs: [{ kind: "task", id: "t2", label: "표기 정하기", at: "2026-10-02" }],
  trigger: "task_done",
  triggerTaskId: "t2",
  createdAt: new Date("2026-10-02T00:00:00Z"),
}

test("카드 — 새 카드는 create · 분류, 고치기는 update · 대상, 갈 곳이 없으면 stale", () => {
  const ev = legacyEvidence(card.sourceRefs, msgs, NOW)
  const created = cardToProposal(card, ev)!
  assert.equal(created.op, "create")
  assert.equal(created.objectId, null)
  assert.equal((created.payload as { category: string }).category, "cat-1")
  assert.deepEqual((created.payload as { source_refs: unknown }).source_refs, card.sourceRefs)
  assert.equal(created.legacyRef, `card:${card.id}`)
  const update = cardToProposal({ ...card, cardId: "card-9", categoryId: null }, ev)!
  assert.equal(update.op, "update")
  assert.equal(update.objectId, "card-9")
  assert.equal((update.payload as { category: unknown }).category, null)
  assert.equal(cardToProposal({ ...card, cardId: null, categoryId: null }, ev)!.status, "stale")
})
