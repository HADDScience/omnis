// 보는 사람의 토큰 재료를 DB 에서 읽는다 — 요청마다 한 번. 토큰 계산 자체는 lib/objects/access.ts(viewerFrom).
// 방 권한은 #160 과 같은 규칙이다: 전사방은 누구나(토큰 없음), 나머지는 지금 참여자만. 관리자 예외는 없다.
import { prisma } from "@/lib/db"
import { ACTIVE_MEMBER_WHERE, isActiveAccount } from "@/lib/active-members"
import { activeReviewerIds, isHrReviewer } from "@/lib/hr/reviewers"
import { getIpAccess } from "@/lib/ip-data"
import { currentTenant } from "@/lib/tenant"
import { intersectViewers, viewerFrom, type Viewer } from "./access"

/** MCP · 앱 AI 의 Caller 에서 쓰는 부분만(lib/omnis-mcp.ts Caller) */
export interface ViewerCaller {
  userId: string
  role: "ADMIN" | "MEMBER"
  ip: unknown | null
  /**
   * "members" — 답이 여러 사람 앞에 붙는 자리(질문 경로). 부른 사람이 아니라 재직 구성원 모두의 교집합으로 본다(audienceViewer)
   */
  audience?: "members"
}

export async function viewerFor(caller: ViewerCaller): Promise<Viewer> {
  const [user, hr, rooms] = await Promise.all([
    prisma.user.findUnique({ where: { id: caller.userId }, select: { isActive: true, staffProfile: { select: { employment: true } } } }),
    isHrReviewer(caller.userId),
    prisma.chatRoomMember.findMany({ where: { userId: caller.userId, room: { kind: { not: "COMPANY" } } }, select: { roomId: true } }),
  ])
  return viewerFrom({
    userId: caller.userId,
    active: !!user && isActiveAccount(user),
    admin: caller.role === "ADMIN",
    ip: caller.ip !== null,
    hr,
    roomIds: rooms.map((r) => r.roomId),
  })
}

const AUDIENCE_TTL_MS = 30_000
let audienceCache: { key: string; at: number; viewer: Promise<Viewer> } | null = null

/**
 * 재직 구성원 모두의 교집합 — 질문 경로의 답처럼 여러 사람이 보는 자리에 쓴다(lib/objects/access.ts intersectViewers).
 * 구성원마다 viewerFor 와 같은 재료(역할 · IP · 채용 담당 · 참여 방)로 토큰을 만들고 모두가 가진 것만 남긴다.
 * 30초 동안 같은 값을 쓴다(질문 한 번에 도구를 여러 번 불러도 한 번만 센다). 회사 경계(currentTenant)를 키에 넣는다.
 */
export function audienceViewer(): Promise<Viewer> {
  const key = currentTenant()
  if (audienceCache && audienceCache.key === key && Date.now() - audienceCache.at < AUDIENCE_TTL_MS) return audienceCache.viewer
  const viewer = (async () => {
    const [users, hr, rooms] = await Promise.all([
      // 답을 보는 사람들 — 시험 계정은 뺀다(어느 방에도 없어 교집합을 좁힌다)
      prisma.user.findMany({ where: ACTIVE_MEMBER_WHERE, select: { id: true, role: true } }),
      activeReviewerIds(),
      prisma.chatRoomMember.findMany({ where: { user: ACTIVE_MEMBER_WHERE, room: { kind: { not: "COMPANY" } } }, select: { userId: true, roomId: true } }),
    ])
    const hrSet = new Set(hr)
    const viewers = await Promise.all(
      users.map(async (u) =>
        viewerFrom({
          userId: u.id,
          active: true,
          admin: u.role === "ADMIN",
          ip: (await getIpAccess(u.id)) !== null,
          hr: hrSet.has(u.id),
          roomIds: rooms.filter((r) => r.userId === u.id).map((r) => r.roomId),
        })
      )
    )
    return intersectViewers(viewers)
  })()
  audienceCache = { key, at: Date.now(), viewer }
  viewer.catch(() => (audienceCache = null))
  return viewer
}

/** 부르는 자리에 맞는 보는 사람 — 질문 경로(audience: members)면 교집합, 아니면 부른 사람 */
export const viewerForCaller = (caller: ViewerCaller): Promise<Viewer> => (caller.audience === "members" ? audienceViewer() : viewerFor(caller))

/** 화면 API 의 보는 사람 — 세션의 사람 id 로 역할 · IP 구성원을 읽어 viewerFor 와 같은 토큰을 만든다 */
export async function viewerForUser(userId: string): Promise<Viewer> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  return viewerFor({ userId, role: user?.role === "ADMIN" ? "ADMIN" : "MEMBER", ip: await getIpAccess(userId) })
}
