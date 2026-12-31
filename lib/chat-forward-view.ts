// 전달한 글을 화면 모양으로 — 글 API · 방 첫 화면(lib/chat-message-shape.ts) · 업무방(lib/chat-task-room.ts) · 업무 상세가 같이 쓴다.
//
// 원래 글의 방 이름 · 주소는 보는 사람이 지금 그 글을 읽을 수 있을 때만 싣는다. 아니면 원래 글 id 도 싣지 않는다
// — 방이 있다는 것, 어느 회의록인지가 새지 않게. 쓴 사람 · 시각은 전달한 글의 일부라 늘 보인다.
import type { Prisma } from "@/generated/prisma/client"
import { prismaAll } from "@/lib/db"
import { messageWhereFor } from "@/lib/access/where"
import { COMPANY_ROOM_ID } from "@/lib/chat-rooms"
import { isIntern } from "@/lib/access/principal"
import { peopleRoomTitle } from "@/lib/chat-people-rules"
import type { MeetingCard } from "@/lib/meeting-card"
import type { ForwardedMeeting, ForwardView } from "@/lib/chat-forward-rules"

export const FORWARD_SELECT = {
  select: { sourceMessageId: true, authorName: true, sentAt: true, comment: true, body: true, meeting: true },
} as const

export type ForwardRow = Prisma.ChatMessageForwardGetPayload<typeof FORWARD_SELECT>
interface RowWithForward {
  id: string
  deletedAt: Date | null
  forward: ForwardRow | null
}

/** 전달한 회의록의 카드 — id 는 이 글의 id 다(회의록 id 를 내보내지 않는다) */
export function forwardedMeetingCard(row: RowWithForward): MeetingCard | null {
  const m = row.deletedAt ? null : (row.forward?.meeting as unknown as ForwardedMeeting | null | undefined)
  return m ? { ...m.card, id: row.id } : null
}

/** 글 id → 전달 정보. 지운 글은 빠진다 */
export async function forwardViews(rows: RowWithForward[], viewerId: string): Promise<Map<string, ForwardView>> {
  const live = rows.flatMap((r) => (r.forward && !r.deletedAt ? [{ id: r.id, f: r.forward }] : []))
  if (live.length === 0) return new Map()
  const [where, intern] = await Promise.all([messageWhereFor(viewerId), isIntern(viewerId)])
  const sources = await prismaAll.chatMessage.findMany({
    where: { AND: [{ id: { in: [...new Set(live.map((x) => x.f.sourceMessageId))] }, deletedAt: null }, where] },
    select: {
      id: true, roomId: true, threadOnly: true,
      task: { select: { id: true, name: true } },
      room: { select: { kind: true, name: true, dmKey: true, members: { select: { user: { select: { id: true, name: true } } } } } },
    },
  })
  const places = new Map(
    sources.map((s) => {
      const anchor = `#m-${encodeURIComponent(s.id)}`
      // 업무방 글, 그리고 인턴이 보는 업무 글(전사방은 열리지 않는다)은 업무방으로
      const asTask = s.task && (s.threadOnly || s.room.kind === "TASK" || (intern && s.roomId === COMPANY_ROOM_ID))
      return [
        s.id,
        asTask
          ? { title: s.task!.name, href: `/chat/task/${encodeURIComponent(s.task!.id)}${anchor}` }
          : { title: peopleRoomTitle(s.room, s.room.members.map((m) => m.user), viewerId), href: `/chat/${encodeURIComponent(s.roomId)}${anchor}` },
      ] as const
    }),
  )
  return new Map(
    live.map(({ id, f }) => [
      id,
      { authorName: f.authorName, sentAt: f.sentAt.toISOString(), comment: f.comment, body: f.body, source: places.get(f.sourceMessageId) ?? null },
    ]),
  )
}
