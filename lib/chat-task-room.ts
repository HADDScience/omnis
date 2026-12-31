// 업무방 하나의 글 — 메신저 업무방(/chat/task/[taskId])과 오른쪽 패널의 업무방이 함께 읽는다.
// 업무방은 표가 없다. 업무에 묶인 글(taskId)을 방처럼 보여 준다. 업무 · 업무 카드는 전사 공개라 로그인한 구성원이면 읽는다
import { attachAwareText } from "@/lib/attachment-text"
import { internMessageWhere, principalFor } from "@/lib/access/principal"
import { prismaAll as prisma } from "@/lib/db"
import { canReadTaskId } from "@/lib/task-access-server"
import { CHAT_DELETED_TEXT } from "@/lib/constants"
import { TASK_THREAD_WHERE } from "@/lib/chat-rooms"
import { roomMuted } from "@/lib/chat-prefs"
import { FORWARD_SELECT, forwardedMeetingCard, forwardViews } from "@/lib/chat-forward-view"
import { MEETING_CARD_SELECT, meetingCardOf, meetingCardUserIds } from "@/lib/meeting-card"
import { weeklyCardsFor } from "@/lib/weekly-report-cards"
import { threadTaskScope } from "@/lib/task-thread-scope-server"
import { threadTaskWhere } from "@/lib/task-thread-scope"

export async function loadTaskRoom(taskId: string, userId: string) {
  // 인턴 — 범위 밖 업무는 없는 업무와 같다(이름도 내놓지 않는다)
  const principal = await principalFor(userId)
  if (principal.kind === "none" || (principal.kind === "intern" && !principal.scope.taskIds.has(taskId))) return null
  // 「참여자만」 업무는 참여자가 아니면 없는 업무와 같다(lib/task-visibility.ts)
  if (!(await canReadTaskId(taskId, userId))) return null
  // 하위 업무(손자까지) 가운데 이 사람이 읽을 수 있는 것의 글도 시간순으로 섞는다(lib/task-thread-scope.ts)
  const scope = await threadTaskScope(taskId, userId)
  const [task, rows, muted] = await Promise.all([
    prisma.task.findUnique({ where: { id: taskId }, select: { id: true, name: true, slug: true, status: true } }),
    prisma.chatMessage.findMany({
      where: { ...threadTaskWhere(scope.ids), ...TASK_THREAD_WHERE },
      orderBy: { createdAt: "asc" },
      include: {
        author: { select: { id: true, name: true } },
        files: { select: { id: true, name: true, path: true, size: true, mimeType: true }, orderBy: { createdAt: "asc" } },
        replyTo: { select: { id: true, content: true, deletedAt: true, _count: { select: { files: true } }, author: { select: { name: true } } } },
        meetingNote: { select: MEETING_CARD_SELECT },
        forward: FORWARD_SELECT,
      },
    }),
    roomMuted(userId, `task:${taskId}`),
  ])
  if (!task) return null

  // 인턴 — 답장 인용이 범위 밖 글(전사방 바닥 · 다른 업무)이면 인용을 싣지 않는다
  const replyIds = principal.kind === "intern" ? [...new Set(rows.map((m) => m.replyTo?.id).filter((x): x is string => !!x))] : []
  const quotable =
    principal.kind === "intern"
      ? new Set(
          replyIds.length
            ? (await prisma.chatMessage.findMany({ where: { AND: [{ id: { in: replyIds } }, internMessageWhere(userId, principal.scope)] }, select: { id: true } })).map((r) => r.id)
            : []
        )
      : null

  // 회의록 글은 카드로 — 카드의 사람 이름을 한 번에 찾는다(lib/chat-message-shape.ts shapeMessages 와 같은 규칙)
  const userIds = [...new Set(rows.flatMap((m) => (m.meetingNote && !m.deletedAt ? meetingCardUserIds(m.meetingNote) : [])))]
  const names = new Map(
    (userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name])
  )

  const [weekly, forwards] = await Promise.all([weeklyCardsFor(rows), forwardViews(rows, userId)])

  // 업무 상세(app/(main)/tasks/[taskId]/page.tsx)와 같은 규칙 — 지운 글은 자리만
  const messages = rows.map((m) => ({
    id: m.id,
    sourceId: m.sourceId,
    content: m.deletedAt ? CHAT_DELETED_TEXT : m.content,
    createdAt: m.createdAt.toISOString(),
    author: { id: m.author.id, name: m.author.name },
    isTaskInstruction: m.isTaskInstruction,
    kind: m.kind,
    files: m.deletedAt ? [] : m.files,
    meeting: m.meetingNote && !m.deletedAt ? meetingCardOf(m.meetingNote, (id) => names.get(id)) : forwardedMeetingCard(m),
    weekly: weekly.get(m.id) ?? null,
    forward: forwards.get(m.id) ?? null,
    editedAt: m.editedAt?.toISOString() ?? null,
    changedAt: m.changedAt?.toISOString() ?? null,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    // 하위 업무 글 — 어느 업무 글인지(이름 · 슬러그). 답장은 그 업무에 저장한다
    thread: (m.taskId && scope.children.get(m.taskId)) || null,
    replyTo: m.replyTo && (!quotable || quotable.has(m.replyTo.id))
      ? {
          id: m.replyTo.id,
          authorName: m.replyTo.author.name,
          content: m.replyTo.deletedAt ? CHAT_DELETED_TEXT : attachAwareText(m.replyTo.content, m.replyTo._count.files).slice(0, 80),
          deleted: !!m.replyTo.deletedAt,
        }
      : null,
  }))
  return { task, messages, muted }
}

export type TaskRoomData = NonNullable<Awaited<ReturnType<typeof loadTaskRoom>>>
