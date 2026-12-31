// 주간보고 양식 — 미리 채우기와 제출. 채팅 ＋ 메뉴 「주간보고」 시트(app/api/reports/weekly/form)와 MCP(write_weekly_report)가 같은 길을 쓴다.
//
// 제출하면 ① 연 자리(업무방 · 전사방 · 1:1 · 단톡)에 글 한 개 ② 그 사람 그 주의 WeeklyReport 한 행(제출 완료).
//   · 같은 자리에 같은 주를 다시 내면 그 글을 고친다. 다른 자리면 새 글이고, 예전 자리의 카드는 그때 낸 내용 그대로다.
//   · 글은 방마다 원래 쓰는 길(postChatMessage · postPeopleMessage)로 쓴다. 업무 카드 AI 재구성은 돌리지 않는다 —
//     보고서에는 다른 업무 이야기가 섞여 있어 그 업무 카드를 엉뚱하게 고친다.
//   · 글과 보고서는 ChatMessage.sourceId(weekly-report:<보고서>:<글>)와 content.posts 로 잇는다. 표를 바꾸지 않았다.
//   · 주간보고 업무(이름에 「주간」 · 「보고」)의 업무방에서 냈고 담당이 나 하나면 그 업무를 완료한다.
import { randomUUID } from "node:crypto"
import type { Prisma } from "@/generated/prisma/client"
import { prisma, prismaAll } from "@/lib/db"
import { internFileWhere, principalFor } from "@/lib/access/principal"
import { postChatMessage } from "@/lib/chat-post"
import { loadPeopleRoom, postPeopleMessage, type PeopleRoomView } from "@/lib/chat-people"
import { roomAccess } from "@/lib/chat-rooms"
import { deleteEmbeddingsSafe, syncEmbeddingsSafe } from "@/lib/embeddings"
import { ATTACH_MAX } from "@/lib/file-access"
import { createNotification, respondToAction } from "@/lib/notifications"
import { describePhotosSafe } from "@/lib/photo-describe"
import { canReadTaskId } from "@/lib/task-access-server"
import { ensureTaskRoom } from "@/lib/task-room"
import { taskVisibleWhere } from "@/lib/task-visibility"
import { updateTask } from "@/lib/task-update"
import { addDays, seoulToday } from "@/lib/task-series"
import { WEEKLY_FILES_MAX, type WeeklyForm, type WeeklyStatus } from "@/lib/schemas/weekly-report"
import {
  formatWeeklyReport, isWeeklyReportTask, weeklyFormOf, weeklyPostsOf, weeklyPushText, weeklySourceId, type WeeklyPost,
} from "@/lib/weekly-report-format"
import { inWeek, shiftWeek, shortDay, thisWeek, weekBounds, weekFromIso, weekOfDate, type ReportWeek } from "@/lib/weekly-report-week"

type Fail = { ok: false; status: number; error: string }
const fail = (status: number, error: string): Fail => ({ ok: false, status, error })

export interface WeeklyPlace {
  roomId: string
  taskId: string | null
  people: PeopleRoomView | null
}

/** 올릴 자리 — 이 사람이 글을 쓸 수 있는 방만. 없는 방 · 못 보는 방 · 범위 밖 업무는 같은 404 */
export async function weeklyPlace(userId: string, roomId: string | null, taskId: string | null): Promise<{ ok: true; place: WeeklyPlace } | Fail> {
  const gone = fail(404, "방을 찾을 수 없습니다")
  const room = roomId ? await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { kind: true } }) : null
  if (room?.kind === "DM" || room?.kind === "GROUP") {
    const people = await loadPeopleRoom(roomId!, userId)
    return people ? { ok: true, place: { roomId: roomId!, taskId: null, people } } : gone
  }
  const task = taskId ?? (room?.kind === "TASK" ? roomId : null)
  if (task) {
    const who = await principalFor(userId)
    if (who.kind === "none" || (who.kind === "intern" && !who.scope.taskIds.has(task)) || !(await canReadTaskId(task, userId))) return gone
    return { ok: true, place: { roomId: task, taskId: task, people: null } }
  }
  if (!room) return gone
  if (room.kind !== "COMPANY") return fail(400, "이 방에는 주간보고를 올릴 수 없어요")
  return (await roomAccess(roomId!, userId)) === "ok" ? { ok: true, place: { roomId: roomId!, taskId: null, people: null } } : gone
}

const samePlace = (p: WeeklyPost, place: WeeklyPlace) => p.roomId === place.roomId && p.taskId === place.taskId

/** 이 자리에 낸, 아직 살아 있는 내 글 */
async function livePost(userId: string, reportId: string, content: unknown, place: WeeklyPlace): Promise<{ id: string; content: string } | null> {
  const ids = weeklyPostsOf(content).filter((p) => samePlace(p, place)).map((p) => p.messageId)
  if (ids.length === 0) return null
  return prisma.chatMessage.findFirst({
    where: { id: { in: ids }, roomId: place.roomId, authorId: userId, deletedAt: null, sourceId: { startsWith: `weekly-report:${reportId}:` } },
    orderBy: { createdAt: "desc" },
    select: { id: true, content: true },
  })
}

export interface WeeklyPrefill {
  me: string
  week: ReportWeek
  /** 고를 수 있는 주 — 이번 주 · 지난주(지난 보고서를 고칠 때는 그 주도) */
  weeks: ReportWeek[]
  items: { taskId: string; name: string; status: WeeklyStatus; note: string; membersOnly: boolean }[]
  next: { taskId: string; name: string; schedule: string; note: string }[]
  /** 이 자리의 글에 붙일 수 있는 수 — 1:1 · 단톡은 적다 */
  filesMax: number
  /** 이미 쓴 것 — 있으면 시트가 이것으로 연다 */
  saved: { form: WeeklyForm; submittedAt: string | null; updatedAt: string; posted: boolean; files: { id: string; name: string; mimeType: string }[] } | null
}

/** 업무방에서 열었으면 그 업무 마감이 든 주(지난주까지만) — 금요일 마감을 월요일에 쓰는 사람이 지난주를 다시 고르지 않게 */
async function defaultWeek(taskId: string | null): Promise<ReportWeek> {
  const now = thisWeek()
  const task = taskId ? await prismaAll.task.findUnique({ where: { id: taskId }, select: { name: true, deadline: true, status: true } }) : null
  if (!task?.deadline || task.status === "DONE" || !isWeeklyReportTask(task.name)) return now
  const last = shiftWeek(now, -1)
  return inWeek(last, task.deadline) ? last : now
}

/** 그 주의 내 업무 · 다음 주 마감 업무 · 이미 쓴 양식 */
export async function weeklyPrefill(
  userId: string,
  input: { week?: string | null; roomId?: string | null; taskId?: string | null }
): Promise<{ ok: true; prefill: WeeklyPrefill } | Fail> {
  let place: WeeklyPlace | null = null
  if (input.roomId || input.taskId) {
    const r = await weeklyPlace(userId, input.roomId ?? null, input.taskId ?? null)
    if (!r.ok) return r
    place = r.place
  }
  const asked = input.week ? weekFromIso(input.week) : null
  if (input.week && !asked) return fail(400, "없는 주입니다")
  const now = thisWeek()
  const week = asked ?? (await defaultWeek(place?.taskId ?? null))
  if (week.start > now.start) return fail(400, "다음 주 보고서는 아직 쓸 수 없어요")
  const { from, to } = weekBounds(week)
  const next = weekBounds(shiftWeek(week, 1))
  const during = { gte: from, lte: to }

  const [tasks, upcoming, report] = await Promise.all([
    prismaAll.task.findMany({
      where: {
        AND: [taskVisibleWhere(userId)],
        assignees: { some: { userId } },
        archived: false,
        createdAt: { lte: to },
        OR: [
          { completedAt: during },
          // 끝나지 않았거나 그 주가 지나서 끝난 업무 — 그 주에 움직였거나 진행 중인 것
          {
            AND: [{ OR: [{ status: { not: "DONE" } }, { completedAt: { gt: to } }] }],
            OR: [{ status: { in: ["IN_PROGRESS", "REVIEW"] } }, { createdAt: during }, { updatedAt: during }, { workStart: during }, { deadline: during }],
          },
        ],
      },
      select: { id: true, name: true, status: true, completedAt: true, visibility: true },
      orderBy: [{ deadline: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
      take: 40,
    }),
    prisma.task.findMany({
      where: { assignees: { some: { userId } }, archived: false, status: { not: "DONE" }, deadline: { gte: next.from, lte: next.to } },
      select: { id: true, name: true, deadline: true },
      orderBy: { deadline: "asc" },
      take: 20,
    }),
    prisma.weeklyReport.findUnique({ where: { ownerId_isoWeek: { ownerId: userId, isoWeek: week.isoWeek } } }),
  ])
  const form = weeklyFormOf(report?.content)
  const post = report && place ? await livePost(userId, report.id, report.content, place) : null
  const files = post ? await prisma.file.findMany({ where: { messageId: post.id }, select: { id: true, name: true, mimeType: true }, orderBy: { createdAt: "asc" } }) : []
  const weeks = [now, shiftWeek(now, -1)]
  return {
    ok: true,
    prefill: {
      me: userId,
      week,
      weeks: weeks.some((w) => w.isoWeek === week.isoWeek) ? weeks : [...weeks, week],
      items: tasks
        .filter((t) => !isWeeklyReportTask(t.name))
        .map((t) => ({ taskId: t.id, name: t.name.slice(0, 120), status: t.status === "DONE" && t.completedAt && t.completedAt <= to ? "done" : "doing", note: "", membersOnly: t.visibility === "MEMBERS" })),
      next: upcoming
        .filter((t) => !isWeeklyReportTask(t.name))
        .map((t) => ({ taskId: t.id, name: t.name.slice(0, 120), schedule: t.deadline ? shortDay(seoulToday(t.deadline)) : "", note: "" })),
      filesMax: place?.people ? ATTACH_MAX : WEEKLY_FILES_MAX,
      saved:
        report && form
          ? { form, submittedAt: report.submittedAt?.toISOString() ?? null, updatedAt: report.updatedAt.toISOString(), posted: !!post, files }
          : null,
    },
  }
}

export interface WeeklySaveInput {
  week: string
  form: WeeklyForm
  roomId?: string | null
  taskId?: string | null
  /** 이 글에 붙어 있어야 할 첨부 전부 — 이미 붙은 것과 새로 올린 것. 빠진 것은 글에서 뗀다. 주지 않으면 첨부를 건드리지 않는다 */
  fileIds?: string[]
  /** false 면 저장만(상태를 바꾸지 않는다) */
  submit: boolean
}
export type WeeklySaveResult = { ok: true; reportId: string; title: string; messageId: string | null; edited: boolean; taskDone: boolean } | Fail

export async function saveWeeklyForm(user: { id: string; name: string }, input: WeeklySaveInput): Promise<WeeklySaveResult> {
  const week = weekFromIso(input.week)
  if (!week) return fail(400, "없는 주입니다")
  if (week.start > thisWeek().start) return fail(400, "다음 주 보고서는 아직 쓸 수 없어요")
  let place: WeeklyPlace | null = null
  if (input.roomId || input.taskId) {
    const r = await weeklyPlace(user.id, input.roomId ?? null, input.taskId ?? null)
    if (!r.ok) return r
    place = r.place
  }

  const key = { ownerId_isoWeek: { ownerId: user.id, isoWeek: week.isoWeek } }
  const before = await prisma.weeklyReport.findUnique({ where: key })
  const old = before && place ? await livePost(user.id, before.id, before.content, place) : null

  // 첨부 — 새로 붙일 것은 내가 올려 아직 아무 데도 안 붙은 것만
  const attached = old ? (await prisma.file.findMany({ where: { messageId: old.id }, select: { id: true } })).map((f) => f.id) : []
  const wanted = place ? (input.fileIds ?? attached) : []
  const added = wanted.filter((id) => !attached.includes(id))
  const removed = attached.filter((id) => !wanted.includes(id))
  const max = place?.people ? ATTACH_MAX : WEEKLY_FILES_MAX
  if (wanted.length > max) return fail(400, `파일은 ${max}개까지 붙일 수 있어요`)
  if (added.length) {
    const who = await principalFor(user.id)
    const usable = await prisma.file.count({
      where: {
        id: { in: added }, messageId: null, taskId: null,
        OR: [{ privateToUserId: user.id }, { privateToUserId: null, ...(who.kind === "intern" ? { AND: [internFileWhere(user.id, who.scope)] } : {}) }],
      },
    })
    if (usable !== added.length) return fail(409, "붙일 수 없는 파일이 있어요. 빼고 다시 올려 주세요")
  }

  const body = formatWeeklyReport(input.form, week)
  let messageId = old?.id ?? null
  if (place && !old) {
    if (place.people) {
      const posted = await postPeopleMessage(user, place.people, { content: body, pushText: weeklyPushText(week) })
      if (!posted.ok) return posted
      messageId = posted.message.id
    } else {
      if (place.taskId) await ensureTaskRoom(place.taskId)
      const posted = await postChatMessage(
        { user, roomId: place.roomId, content: body, taskId: place.taskId, threadOnly: !!place.taskId, pushText: weeklyPushText(week) },
        { deferRebuild: true }
      )
      if (!posted.message) return fail(500, "글을 올리지 못했습니다")
      messageId = posted.message.id
    }
  }

  const reportId = before?.id ?? randomUUID()
  const now = new Date()
  const { from, to } = weekBounds(week)
  const title = `${week.isoWeek} 주간보고 - ${user.name}`
  try {
    await prisma.$transaction(async (tx) => {
      const names = (s: WeeklyStatus[]) => input.form.items.filter((t) => s.includes(t.status)).map((t) => t.name)
      const kept = (before?.content ?? {}) as Record<string, unknown>
      const posts = weeklyPostsOf(kept)
      const content = {
        ...kept,
        form: input.form,
        completed: names(["done"]),
        inProgress: names(["doing", "hold"]),
        posts: messageId && place ? [...posts.filter((p) => p.messageId !== messageId), { messageId, roomId: place.roomId, taskId: place.taskId, form: input.form }] : posts,
      } as unknown as Prisma.InputJsonValue
      const status = input.submit ? { status: "제출 완료", submittedAt: before?.status === "제출 완료" && before.submittedAt ? before.submittedAt : now } : {}
      await tx.weeklyReport.upsert({
        where: key,
        update: { content, weekStart: from, weekEnd: to, ...status },
        create: { id: reportId, title, ownerId: user.id, isoWeek: week.isoWeek, weekStart: from, weekEnd: to, content, ...status },
      })
      if (!messageId || !place) return
      if (old && old.content !== body) await tx.chatMessageRevision.create({ data: { messageId, content: old.content, editedById: user.id } })
      const changed = old && (old.content !== body || added.length > 0 || removed.length > 0)
      await tx.chatMessage.update({
        where: { id: messageId },
        // changedAt — 글을 먼저 읽어 간 화면도 카드로 다시 그린다
        data: { sourceId: weeklySourceId(reportId, messageId), changedAt: now, ...(old ? { content: body } : {}), ...(changed ? { editedAt: now } : {}) },
      })
      if (added.length) {
        const claimed = await tx.file.updateMany({
          where: { id: { in: added }, messageId: null, taskId: null, OR: [{ privateToUserId: user.id }, { privateToUserId: null }] },
          data: { messageId, taskId: place.taskId, privateToUserId: place.people ? user.id : null },
        })
        if (claimed.count !== added.length) throw new Error("첨부가 그사이 다른 글에 붙었습니다")
      }
      // 뗀 파일은 올린 사람만 보는 것으로 되돌린다 — 공개로 두면 「참여자만」 업무의 첨부가 모두에게 열린다
      if (removed.length) await tx.file.updateMany({ where: { id: { in: removed }, messageId }, data: { messageId: null, taskId: null, privateToUserId: user.id } })
    })
  } catch (err) {
    // 보고서를 못 남겼으면 방금 올린 글을 거둔다 — 보고서 없는 「주간보고」 글이 남지 않게
    if (messageId && !old) await prisma.chatMessage.update({ where: { id: messageId }, data: { deletedAt: new Date(), changedAt: new Date() } }).catch(() => {})
    throw err
  }

  for (const id of removed) void deleteEmbeddingsSafe("PHOTO", id)
  if (place && !place.people && added.length) describePhotosSafe(added, user.id)
  await Promise.all([
    syncEmbeddingsSafe("WEEKLY_REPORT", reportId, user.id),
    old && place && !place.people ? syncEmbeddingsSafe("CHAT_MESSAGE", old.id, user.id) : null,
  ])
  const taskDone = input.submit && place?.taskId ? await completeWeeklyTask(user, place.taskId, week) : false
  return { ok: true, reportId, title: before?.title ?? title, messageId, edited: !!old, taskDone }
}

/**
 * 주간보고 업무를 낸 사람이 혼자 맡았으면 완료로 — 떠 있는 「완료로 표시할까요?」 가 있으면 그것에 답한 것과 같고, 없으면 업무 상세에서 완료한 것과 같다.
 * 여럿이 맡은 업무는 한 사람이 냈다고 끝난 것이 아니다. 마감이 다른 주인 업무(다른 회차)도 그대로 둔다
 */
async function completeWeeklyTask(user: { id: string; name: string }, taskId: string, week: ReportWeek): Promise<boolean> {
  const task = await prismaAll.task.findUnique({
    where: { id: taskId },
    select: { name: true, slug: true, status: true, deadline: true, instructorId: true, assignees: { select: { userId: true } } },
  })
  if (!task || task.status === "DONE" || !isWeeklyReportTask(task.name)) return false
  if (task.assignees.length !== 1 || task.assignees[0].userId !== user.id) return false
  if (task.deadline && !inWeek(week, task.deadline)) return false
  try {
    const asked = await prisma.notification.findFirst({ where: { userId: user.id, entityId: taskId, actionType: "confirm_done", resolvedAt: null }, select: { id: true } })
    if (asked) {
      const r = await respondToAction(user.id, user.name, asked.id, "confirm_done")
      return "ok" in r
    }
    const r = await updateTask(taskId, user.id, { status: "DONE" })
    if ("error" in r) return false
    if (task.instructorId !== user.id)
      await createNotification(task.instructorId, "task_status_changed", "업무 완료", `${user.name}님이 #${task.slug} 업무를 완료했습니다.`, taskId)
    return true
  } catch (err) {
    // 보고서는 이미 냈다 — 완료 처리만 안 된 채로 두고 화면에는 완료로 말하지 않는다
    console.error("[weekly-report] 업무 완료 실패", { taskId, err })
    return false
  }
}

/** 보고서 화면의 「고치기」 가 열 자리 — 마지막으로 낸, 아직 살아 있고 지금도 쓸 수 있는 글의 자리. 없으면 null(보고서만 고친다) */
export async function lastWeeklyPlace(userId: string, report: { id: string; content: unknown }): Promise<{ roomId: string; taskId: string | null } | null> {
  for (const p of weeklyPostsOf(report.content).reverse()) {
    const r = await weeklyPlace(userId, p.roomId, p.taskId)
    if (r.ok && (await livePost(userId, report.id, report.content, r.place))) return { roomId: p.roomId, taskId: p.taskId }
  }
  return null
}

/** 도구가 받는 주 — "this" · "last" · "2026-W53" · 그 주의 날짜 */
export function weekArg(v: string): ReportWeek | null {
  if (!v || v === "this") return thisWeek()
  if (v === "last") return shiftWeek(thisWeek(), -1)
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return addDays(v, 0) === v ? weekOfDate(v) : null
  return weekFromIso(v)
}
