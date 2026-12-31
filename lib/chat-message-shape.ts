import type { Prisma } from "@/generated/prisma/client"
import { attachAwareText } from "@/lib/attachment-text"
import { CHAT_DELETED_TEXT } from "@/lib/constants"
import { prisma } from "@/lib/db"
import { displayAuthor, EXTERNAL_SPEAKER_SELECT } from "@/lib/external-speaker"
import { MEETING_CARD_SELECT, meetingCardOf, meetingCardUserIds, type MeetingCard, type MeetingCardRow } from "@/lib/meeting-card"
import { weeklyCardsFor } from "@/lib/weekly-report-cards"
import type { WeeklyCard } from "@/lib/weekly-report-format"

// 글 한 줄의 모양 — 글 API 와 방 화면이 같은 것을 쓴다. 다르면 방 화면이 준 글과 폴링이 준 글의 칸이 어긋난다

export const MESSAGE_INCLUDE = {
  author: { select: { id: true, name: true, isTestAccount: true } },
  externalSpeaker: EXTERNAL_SPEAKER_SELECT,
  // TASK_CREATED 메시지가 생성된 업무의 프리뷰 카드를 그릴 수 있도록 핵심 필드 포함
  task: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      priority: true,
      deadline: true,
      assignees: { select: { user: { select: { id: true, name: true } } } },
      _count: { select: { checklists: true } },
    },
  },
  files: { select: { id: true, name: true, path: true, size: true, mimeType: true } },
  replyTo: { select: { id: true, content: true, deletedAt: true, _count: { select: { files: true } }, author: { select: { name: true } }, externalSpeaker: EXTERNAL_SPEAKER_SELECT } },
  // 회의록 글 — 채팅에서 카드로 그린다(lib/meeting-card.ts). 본문은 그대로 남는다
  meetingNote: { select: MEETING_CARD_SELECT },
} satisfies Prisma.ChatMessageInclude

export type MessageRow = Prisma.ChatMessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>

// 지운 글은 자리만 남긴다 — 본문과 첨부는 내려보내지 않는다(행은 DB 에 그대로 있다)
export function shapeMessage({ externalSpeaker, meetingNote, ...m }: MessageRow) {
  return {
    ...m,
    // 카드는 shapeMessages 가 사람 이름을 찾아 채운다 — 여기서는 원본 행만 넘긴다. 지운 글은 카드 없이 자리만
    _meetingRow: m.deletedAt ? null : (meetingNote as MeetingCardRow | null),
    // 시험 계정(lib/test-accounts.ts)의 글은 「시험」 표시를 단다
    author: (({ isTestAccount, ...a }) => ({ ...displayAuthor(a, externalSpeaker), ...(isTestAccount && !externalSpeaker ? { test: true as const } : {}) }))(m.author),
    content: m.deletedAt ? CHAT_DELETED_TEXT : m.content,
    files: m.deletedAt ? [] : m.files,
    replyTo: m.replyTo
      ? {
          id: m.replyTo.id,
          authorName: displayAuthor({ id: "", name: m.replyTo.author.name }, m.replyTo.externalSpeaker).name,
          content: m.replyTo.deletedAt ? CHAT_DELETED_TEXT : attachAwareText(m.replyTo.content, m.replyTo._count.files).slice(0, 80),
          deleted: !!m.replyTo.deletedAt,
        }
      : null,
  }
}

export type ShapedMessage = Omit<ReturnType<typeof shapeMessage>, "_meetingRow"> & { meeting: MeetingCard | null; weekly: WeeklyCard | null }

/**
 * 글 여러 줄을 화면 모양으로 — 회의록 글에는 카드(meeting), 주간보고 글에는 카드(weekly)를 붙인다. 카드의 사람 이름은 한 번에 찾는다.
 * 글 API · 방 첫 화면이 같이 쓴다(한쪽만 카드가 있으면 폴링이 준 글과 칸이 어긋난다)
 */
export async function shapeMessages(rows: MessageRow[]): Promise<ShapedMessage[]> {
  const shaped = rows.map(shapeMessage)
  const ids = [...new Set(shaped.flatMap((m) => (m._meetingRow ? meetingCardUserIds(m._meetingRow) : [])))]
  const [users, weekly] = await Promise.all([
    ids.length ? prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [],
    weeklyCardsFor(rows),
  ])
  const names = new Map(users.map((u) => [u.id, u.name]))
  return shaped.map(({ _meetingRow, ...m }) => ({
    ...m,
    meeting: _meetingRow ? meetingCardOf(_meetingRow, (id) => names.get(id)) : null,
    weekly: weekly.get(m.id) ?? null,
  }))
}
