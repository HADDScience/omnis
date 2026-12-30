// 요청한 사람이 누구인가(직원 · 인턴 · 막힘)와, 인턴이면 그 범위 — DB 를 읽는 쪽. 판정 규칙은 lib/access/intern-policy.ts.
// 설계: omnis-reports/intern-role-design-261209.md §2.
//
// 캐시를 두지 않는다 — grant · revoke · 역할 바꾸기 · 업무 옮기기가 다음 요청에 바로 먹어야 한다.
// 직원은 역할 한 줄만 읽는다. 인턴은 업무 나무(재귀 질의 하나) · 방 · grant 를 읽는다.
//
// 인턴 업무 범위 = 뿌리(맡은 업무 · 직접 만든 업무 · grant task)와 그 하위 전체. 위(상위 업무)와 옆(같은 프로젝트의 다른 업무)은 범위 밖이다.
import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/db"
import { accessExpired } from "./intern-policy"

export interface InternScope {
  /** 볼 수 있는 업무 — 뿌리와 그 하위 전체 */
  taskIds: ReadonlySet<string>
  /** 뿌리 — 빵부스러기가 여기서 시작한다 */
  rootTaskIds: ReadonlySet<string>
  /** 참여자인 방(1:1 · 단톡 · 옴니스 1:1) + grant room */
  roomIds: ReadonlySet<string>
  /** grant room — 전사방을 열 때 쓴다 */
  grantedRoomIds: ReadonlySet<string>
  /** grant knowledge_card + grant category 안의 카드 */
  cardIds: ReadonlySet<string>
  categoryIds: ReadonlySet<string>
  /** grant nas_folder 경로 */
  nasFolders: readonly string[]
}

export type Principal =
  | { kind: "staff"; userId: string; role: "ADMIN" | "MEMBER" }
  | { kind: "intern"; userId: string; scope: InternScope }
  | { kind: "none"; userId: string | null }

const ROOM_KINDS_WITH_MEMBERS = ["DM", "GROUP", "OMNIS_DM"] as const

/** 인턴 범위의 업무 id — 뿌리와 그 하위(UNION 이라 혹시 고리가 있어도 끝난다) */
async function internTaskTree(userId: string): Promise<{ all: string[]; roots: string[] }> {
  const rows = await prisma.$queryRaw<{ id: string; root: boolean }[]>`
    WITH RECURSIVE roots AS (
      SELECT t."id" FROM "Task" t WHERE t."instructorId" = ${userId}
      UNION
      SELECT a."taskId" FROM "TaskAssignee" a WHERE a."userId" = ${userId}
      UNION
      SELECT g."target" FROM "InternGrant" g
        WHERE g."kind" = 'task' AND g."revokedAt" IS NULL AND (g."userId" = ${userId} OR g."userId" IS NULL)
    ), tree AS (
      SELECT t."id" FROM "Task" t WHERE t."id" IN (SELECT "id" FROM roots)
      UNION
      SELECT c."id" FROM "Task" c JOIN tree p ON c."parentTaskId" = p."id"
    )
    SELECT tree."id", (tree."id" IN (SELECT "id" FROM roots)) AS "root" FROM tree
      JOIN "Task" v ON v."id" = tree."id"
      -- 「참여자만」 업무는 범위 안이어도 그 업무 참여자일 때만(lib/task-visibility.ts)
      WHERE v."visibility" = 'PUBLIC' OR v."instructorId" = ${userId}
         OR EXISTS (SELECT 1 FROM "TaskAssignee" x WHERE x."taskId" = v."id" AND x."userId" = ${userId})
  `
  return { all: rows.map((r) => r.id), roots: rows.filter((r) => r.root).map((r) => r.id) }
}

export async function internScopeFor(userId: string): Promise<InternScope> {
  const grantWhere = { revokedAt: null, OR: [{ userId }, { userId: null }] } satisfies Prisma.InternGrantWhereInput
  const [tree, members, grants] = await Promise.all([
    internTaskTree(userId),
    prisma.chatRoomMember.findMany({ where: { userId, room: { kind: { in: [...ROOM_KINDS_WITH_MEMBERS] } } }, select: { roomId: true } }),
    prisma.internGrant.findMany({ where: { ...grantWhere, kind: { in: ["knowledge_card", "category", "nas_folder", "room"] } }, select: { kind: true, target: true } }),
  ])
  const of = (k: string) => grants.filter((g) => g.kind === k).map((g) => g.target)
  const categoryIds = of("category")
  const inCategories = categoryIds.length
    ? await prisma.omnisCard.findMany({ where: { categoryId: { in: categoryIds } }, select: { id: true } })
    : []
  const grantedRoomIds = of("room")
  return {
    taskIds: new Set(tree.all),
    rootTaskIds: new Set(tree.roots),
    roomIds: new Set([...members.map((m) => m.roomId), ...grantedRoomIds]),
    grantedRoomIds: new Set(grantedRoomIds),
    cardIds: new Set([...of("knowledge_card"), ...inCategories.map((c) => c.id)]),
    categoryIds: new Set(categoryIds),
    nasFolders: of("nas_folder"),
  }
}

/** 요청마다 새로 읽는다. 없는 사람 · 비활성 · 끝나는 날 지남 → none */
export async function principalFor(userId: string | null | undefined): Promise<Principal> {
  if (!userId) return { kind: "none", userId: null }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, isActive: true, accessUntil: true } })
  if (!user || !user.isActive || accessExpired(user.accessUntil)) return { kind: "none", userId }
  if (user.role === "INTERN") return { kind: "intern", userId, scope: await internScopeFor(userId) }
  return { kind: "staff", userId, role: user.role }
}

/** 역할만 — 범위를 읽지 않는 빠른 판정(문 앞에서 쓴다) */
export async function isIntern(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  return u?.role === "INTERN"
}

// ─── where 조각 — 직원은 기존 규칙 그대로, 인턴은 범위 ─────────────────

/** 인턴이 읽는 글 — 참여 방의 글 + 범위 안 업무의 스레드 글(맡기 전 글까지 처음부터) */
export function internMessageWhere(userId: string, scope: InternScope): Prisma.ChatMessageWhereInput {
  return {
    OR: [
      { room: { kind: { in: [...ROOM_KINDS_WITH_MEMBERS] }, members: { some: { userId } } } },
      { roomId: { in: [...scope.grantedRoomIds] } },
      // 업무 스레드(전사방 · 업무방)만 — 단톡방 · 1:1 에서 업무에 이은 글은 그 방 참여자만 읽는다(직원의 visibleMessageWhere 와 같다)
      { taskId: { in: [...scope.taskIds] }, room: { kind: { in: ["COMPANY", "TASK"] } } },
    ],
  }
}

/** 방금 올린, 아직 아무 데도 안 붙은 공개 파일을 올린 사람이 미리 볼 수 있는 시간 — 파일 표에 올린 사람 칸이 없어 시간으로 묶는다 */
export const FRESH_UPLOAD_MS = 60 * 60 * 1000

/**
 * 인턴이 보는 파일 — 읽을 수 있는 글에 붙은 것 + 범위 안 업무에 붙은 것 + 내가 참여자 방에 붙이려고 올린 것
 * + 방금 올린 아직 안 붙은 공개 파일(id 는 uuid 라 남이 짐작하지 못한다). 「공개 파일이면 id 만 알면 열린다」 를 인턴에게는 막는다
 */
export function internFileWhere(userId: string, scope: InternScope, now = new Date()): Prisma.FileWhereInput {
  return {
    OR: [
      { message: internMessageWhere(userId, scope) },
      { taskId: { in: [...scope.taskIds] } },
      { privateToUserId: userId, messageId: null },
      { privateToUserId: null, messageId: null, taskId: null, createdAt: { gte: new Date(now.getTime() - FRESH_UPLOAD_MS) } },
    ],
  }
}

export const internTaskWhere = (scope: InternScope): Prisma.TaskWhereInput => ({ id: { in: [...scope.taskIds] } })

/** 인턴이 이 방을 읽나 — 전사방은 grant room 일 때만. 업무방(id = 업무 id)은 범위 안 업무일 때 */
export function internRoomAllowed(scope: InternScope, roomId: string): boolean {
  return scope.roomIds.has(roomId) || scope.taskIds.has(roomId)
}
