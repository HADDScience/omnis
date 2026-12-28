import assert from "node:assert/strict"
import test from "node:test"

// 전사방 「재직 전원」 에서 인턴이 빠진다 — 푸시 받는 사람 · 서랍 사람 목록 · 전사방에서 부른 옴니스 세션 공유(2026-12-28).
// 인턴이 참여한 업무방 · 사람 방 푸시는 그대로다. 가짜 prisma 를 넣고 DB 없이 본다(lib/db 는 globalThis.prisma 를 먼저 쓴다)
type U = { id: string; name: string; position: string | null; role: string; isActive: boolean; isTestAccount: boolean }
const USERS: U[] = [
  { id: "staff", name: "직원", position: null, role: "MEMBER", isActive: true, isTestAccount: false },
  { id: "admin", name: "관리자", position: null, role: "ADMIN", isActive: true, isTestAccount: false },
  { id: "intern", name: "인턴", position: null, role: "INTERN", isActive: true, isTestAccount: false },
  { id: "tester", name: "시험", position: null, role: "MEMBER", isActive: true, isTestAccount: true },
  { id: "left", name: "퇴사", position: null, role: "MEMBER", isActive: false, isTestAccount: false },
]
// where 를 실제로 읽는다 — 조건을 빼먹으면 시험이 잡는다
function match(u: U, w: Record<string, unknown> = {}): boolean {
  if ("isActive" in w && u.isActive !== w.isActive) return false
  if ("isTestAccount" in w && u.isTestAccount !== w.isTestAccount) return false
  const role = w.role as { not?: string } | undefined
  if (role?.not && u.role === role.not) return false
  const id = w.id as { not?: string; in?: string[] } | undefined
  if (id?.not && u.id === id.not) return false
  if (id?.in && !id.in.includes(u.id)) return false
  return true
}
const pick = (u: U) => ({ id: u.id, name: u.name, position: u.position })
;(globalThis as unknown as { prisma: unknown }).prisma = {
  user: { findMany: async ({ where }: { where?: Record<string, unknown> }) => USERS.filter((u) => match(u, where)).map(pick) },
  chatRoom: { findUnique: async ({ where }: { where: { id: string } }) => ({ kind: where.id === "default-room" ? "COMPANY" : "GROUP" }) },
  chatRoomMember: { findMany: async () => [{ userId: "staff" }, { userId: "intern" }] },
  externalSpeaker: { findMany: async () => [] },
  task: { findUnique: async () => ({ visibility: "PUBLIC", instructorId: "staff", assignees: [{ userId: "intern" }] }) },
  chatMessage: { findMany: async () => [] },
  chatRoomPref: { findMany: async () => [] },
}

test("전사방 푸시 — 인턴 · 시험 계정 · 떠난 사람은 받는 사람에 없다 (거부되어야 하는 경우)", async () => {
  const { audienceOf } = await import("@/lib/chat-push")
  const a = await audienceOf({ kind: "COMPANY", id: "default-room", name: "하드사이언스" })
  if (a.kind !== "COMPANY") return assert.fail("COMPANY")
  assert.deepEqual([...a.activeUserIds].sort(), ["admin", "staff"])
})

test("업무방 푸시 — 인턴이 담당자면 그대로 받는다", async () => {
  const { audienceOf } = await import("@/lib/chat-push")
  const { chatCandidates } = await import("@/lib/notify-rules")
  const a = await audienceOf({ kind: "TASK", id: "t1", name: "회사 공부" })
  assert.ok(chatCandidates(a).includes("intern"))
})

test("단톡방 푸시 — 참여자인 인턴은 그대로 받는다", async () => {
  const { audienceOf } = await import("@/lib/chat-push")
  const { chatCandidates } = await import("@/lib/notify-rules")
  const a = await audienceOf({ kind: "GROUP", id: "g1", name: "인턴방", memberIds: ["staff", "intern"] })
  assert.deepEqual(chatCandidates(a), ["staff", "intern"])
})

test("전사방 서랍 사람 목록 — 인턴이 없다 (거부되어야 하는 경우)", async () => {
  const { listDrawerMembers } = await import("@/lib/room-drawer-server")
  const people = await listDrawerMembers("default-room", "COMPANY")
  assert.deepEqual(people.map((p) => p.id).sort(), ["admin", "staff"])
})

test("단톡방 서랍 사람 목록 — 참여자 인턴은 나온다", async () => {
  const { listDrawerMembers } = await import("@/lib/room-drawer-server")
  const people = await listDrawerMembers("g1", "GROUP")
  // 가짜 chatRoomMember 는 user 를 돌려주지 않아 id 만 본다
  assert.equal(people.length, 2)
})

test("전사방에서 부른 옴니스 세션 — 공유받는 사람에 인턴이 없다 (거부되어야 하는 경우)", async () => {
  const { originMemberIds } = await import("@/lib/omnis-mention-notice")
  const ids = await originMemberIds("default-room")
  assert.ok(!ids.includes("intern"))
  assert.ok(ids.includes("staff"))
  // 사람 방에서 부른 세션은 그 방 참여자 그대로(인턴 포함)
  assert.deepEqual(await originMemberIds("g1"), ["staff", "intern"])
})
