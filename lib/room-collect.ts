// 방별 수집 설정 — 읽기 · 바꾸기(화면 /api/chat/rooms/[roomId]/collect · MCP manage_room action=collect · list_rooms 가 같이 쓴다).
// 규칙은 lib/room-collect-rules.ts. 바꿀 때마다 ActivityLog(room.collect)에 남긴다.
import { prisma } from "@/lib/db"
import { writeActivity } from "@/lib/api"
import { isAdminRole } from "@/lib/admin-access"
import { peopleRoomTitle } from "@/lib/chat-people-rules"
import { canManageCollect, collectDefault, collectLabel, effectiveCollect, isCollectKind } from "@/lib/room-collect-rules"

export const ROOM_COLLECT_ACTION = "room.collect"
export const ROOM_ENTITY = "ChatRoom"

export interface RoomCollectView {
  roomId: string
  kind: string
  title: string
  /** 지금 읽는가 */
  collect: boolean
  /** 값을 정한 적이 없어 기본값을 따르는가 */
  isDefault: boolean
  /** 이 사람이 바꿀 수 있는가 */
  canEdit: boolean
}

/** 관리자 여부는 세션이 아니라 DB 에서 읽는다(역할이 바뀌면 바로 따른다) */
type Who = { userId: string }

/** 볼 수 있는 방(전사방 · 참여자인 방)만. 없거나 못 보면 null, 옴니스 1:1 은 방마다 두지 않아 unsupported */
export async function getRoomCollect(roomId: string, who: Who): Promise<RoomCollectView | null | "unsupported"> {
  const [room, user] = await Promise.all([
    prisma.chatRoom.findUnique({
      where: { id: roomId },
      select: {
        id: true, kind: true, name: true, dmKey: true, collect: true,
        members: { orderBy: [{ joinedAt: "asc" }, { userId: "asc" }], select: { user: { select: { id: true, name: true } } } },
      },
    }),
    prisma.user.findUnique({ where: { id: who.userId }, select: { role: true, isActive: true } }),
  ])
  if (!room || !user?.isActive) return null
  const isMember = room.members.some((m) => m.user.id === who.userId)
  if (room.kind !== "COMPANY" && !isMember) return null
  if (!isCollectKind(room.kind)) return "unsupported"
  return {
    roomId: room.id,
    kind: room.kind,
    title: peopleRoomTitle(room, room.members.map((m) => m.user), who.userId),
    collect: effectiveCollect(room),
    isDefault: room.collect === null,
    canEdit: canManageCollect(room, { isMember, isAdmin: isAdminRole(user.role) }),
  }
}

export type SetCollectResult = { ok: true; view: RoomCollectView; changed: boolean } | { ok: false; status: number; error: string }

export async function setRoomCollect(roomId: string, who: Who, collect: boolean): Promise<SetCollectResult> {
  const view = await getRoomCollect(roomId, who)
  if (!view) return { ok: false, status: 404, error: "방을 찾을 수 없습니다" }
  if (view === "unsupported") return { ok: false, status: 400, error: "옴니스 1:1 은 방마다 수집을 정하지 않습니다(관리자 › 스위치의 「분류가 읽는 곳」)" }
  if (!view.canEdit) return { ok: false, status: 403, error: view.kind === "COMPANY" ? "전사방 수집은 관리자만 바꿀 수 있습니다" : "이 방의 참여자만 바꿀 수 있습니다" }
  if (view.collect === collect && !view.isDefault) return { ok: true, view, changed: false }
  await prisma.chatRoom.update({ where: { id: roomId }, data: { collect } })
  if (view.collect !== collect) {
    await writeActivity({
      userId: who.userId,
      action: ROOM_COLLECT_ACTION,
      entity: ROOM_ENTITY,
      entityId: roomId,
      title: `수집 ${collectLabel(view.collect)} → ${collectLabel(collect)} · ${view.title}`,
      metadata: { kind: view.kind, before: view.collect, after: collect, wasDefault: view.isDefault, default: collectDefault(view.kind) },
    })
  }
  return { ok: true, view: { ...view, collect, isDefault: false }, changed: view.collect !== collect }
}
