// 보는 사람의 토큰 재료를 DB 에서 읽는다 — 요청마다 한 번. 토큰 계산 자체는 lib/objects/access.ts(viewerFrom).
// 방 권한은 #160 과 같은 규칙이다: 전사방은 누구나(토큰 없음), 나머지는 지금 참여자만. 관리자 예외는 없다.
import { prisma } from "@/lib/db"
import { isActiveMember } from "@/lib/active-members"
import { isHrReviewer } from "@/lib/hr/reviewers"
import { viewerFrom, type Viewer } from "./access"

/** MCP · 앱 AI 의 Caller 에서 쓰는 부분만(lib/omnis-mcp.ts Caller) */
export interface ViewerCaller {
  userId: string
  role: "ADMIN" | "MEMBER"
  ip: unknown | null
}

export async function viewerFor(caller: ViewerCaller): Promise<Viewer> {
  const [user, hr, rooms] = await Promise.all([
    prisma.user.findUnique({ where: { id: caller.userId }, select: { isActive: true, staffProfile: { select: { employment: true } } } }),
    isHrReviewer(caller.userId),
    prisma.chatRoomMember.findMany({ where: { userId: caller.userId, room: { kind: { not: "COMPANY" } } }, select: { roomId: true } }),
  ])
  return viewerFrom({
    userId: caller.userId,
    active: !!user && isActiveMember(user),
    admin: caller.role === "ADMIN",
    ip: caller.ip !== null,
    hr,
    roomIds: rooms.map((r) => r.roomId),
  })
}
