import assert from "node:assert/strict"
import test from "node:test"

import { snoozeUntil } from "@/lib/notification-snooze"
import { isPendingAction, isUnresolvedAction } from "@/lib/schemas/notification"

const seoul = (s: string) => new Date(`${s}+09:00`)

test("마감이 앞날이면 마감 다음 평일 아침", () => {
  const now = seoul("2026-12-03T10:00:00") // 목
  assert.deepEqual(snoozeUntil(seoul("2026-12-07T23:59:59"), now), seoul("2026-12-08T08:30:00"))
  // 금요일 마감 → 월요일
  assert.deepEqual(snoozeUntil(seoul("2026-12-04T23:59:59"), now), seoul("2026-12-07T08:30:00"))
  // 서울 0시 30분은 UTC 로 전날이다 — 서울 날짜로 센다
  assert.deepEqual(snoozeUntil(seoul("2026-12-08T00:30:00"), now), seoul("2026-12-09T08:30:00"))
})

test("마감이 없거나 지났으면 이틀 뒤 평일 아침", () => {
  assert.deepEqual(snoozeUntil(null, seoul("2026-12-01T10:00:00")), seoul("2026-12-03T08:30:00"))
  // 목 · 금 → 이틀 뒤가 토 · 일이라 월요일
  assert.deepEqual(snoozeUntil(null, seoul("2026-12-03T10:00:00")), seoul("2026-12-07T08:30:00"))
  assert.deepEqual(snoozeUntil(seoul("2026-11-20T10:00:00"), seoul("2026-12-04T10:00:00")), seoul("2026-12-07T08:30:00"))
  // 해를 넘긴다
  assert.deepEqual(snoozeUntil(null, seoul("2026-12-30T23:00:00")), seoul("2027-01-01T08:30:00"))
})

test("미룬 동안은 재촉하지 않되 지울 수 없고, 시각이 지나면 다시 재촉한다", () => {
  const n = { actionType: "confirm_done", resolvedAt: null, snoozedUntil: "2026-12-07T08:30:00+09:00" }
  assert.equal(isPendingAction(n, seoul("2026-12-07T08:29:59")), false)
  assert.equal(isPendingAction(n, seoul("2026-12-07T08:30:00")), true)
  assert.equal(isUnresolvedAction(n), true)
  assert.equal(isPendingAction({ ...n, resolvedAt: new Date() }, seoul("2026-12-08T00:00:00")), false)
  assert.equal(isPendingAction({ ...n, actionType: null }, seoul("2026-12-08T00:00:00")), false)
  assert.equal(isPendingAction({ ...n, snoozedUntil: null }), true)
})

// respondToAction — 가짜 prisma 를 넣고 DB 없이 본다(lib/db 는 globalThis.prisma 를 먼저 쓴다)
interface Call { where: Record<string, unknown>; data: Record<string, unknown> }
const calls: Call[] = []
let claim = 1
;(globalThis as unknown as { prisma: unknown }).prisma = {
  notification: {
    findFirst: async () => ({ id: "n1", userId: "u1", entityId: "t1", actionType: "confirm_done" }),
    updateMany: async (c: Call) => { calls.push(c); return { count: claim } },
  },
  task: {
    findUnique: async () => ({ id: "t1", slug: "s", name: "업무", instructorId: "u1", status: "IN_PROGRESS", deadline: null }),
    update: async () => ({}),
  },
  checklist: { updateMany: async () => ({}) },
  taskEvent: { createMany: async () => ({ count: 1 }), create: async () => ({}) },
  $transaction: async (x: Promise<unknown>[]) => Promise.all(x),
}

test("「아직이요」는 resolvedAt 을 채우지 않고 snoozedUntil 을 채운다", async () => {
  const { respondToAction } = await import("@/lib/notifications")
  assert.deepEqual(await respondToAction("u1", "담당", "n1", "defer"), { ok: true })
  assert.equal(calls.length, 1)
  assert.equal("resolvedAt" in calls[0].data, false)
  assert.ok((calls[0].data.snoozedUntil as Date) > new Date())
  // 이미 닫았거나 미룬 것은 다시 잡지 않는다
  assert.equal(calls[0].where.resolvedAt, null)
  assert.ok(Array.isArray(calls[0].where.OR))
  claim = 0
  assert.deepEqual(await respondToAction("u1", "담당", "n1", "defer"), { ok: true, alreadyResolved: true })
})

test("업무가 끝나면 남은 완료 확인과 업무 수락을 모두 닫는다", async () => {
  const { resolveDoneTaskActions } = await import("@/lib/notifications")
  calls.length = 0
  await resolveDoneTaskActions("t1")
  assert.deepEqual(calls.map((c) => c.where.actionType).sort(), ["accept_task", "confirm_done"])
  assert.ok(calls.every((c) => c.where.entityId === "t1" && c.where.resolvedAt === null && c.data.resolvedAt instanceof Date))
})
