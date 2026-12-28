import { prisma, prismaAll } from "@/lib/db"
import { sendPushToUser } from "@/lib/push"
import { actingAsTestAccount, isTestAccount } from "@/lib/test-accounts"
import { categoryOfType } from "@/lib/notify-rules"
import { runAfterResponse } from "@/lib/after-response"
import { recordTaskEvents } from "@/lib/task-events"
import { completionPatch } from "@/lib/task-completion"
import { pendingActionWhere, snoozeUntil } from "@/lib/notification-snooze"
import {
  ALLOWED_RESPONSES,
  NotificationActionSchema,
  notificationHref,
  type NotificationAction,
  type NotificationResponse,
} from "@/lib/schemas/notification"

export type ActionResult =
  | { ok: true; alreadyResolved?: true; status?: "DONE" }
  | { error: string; code: 400 | 404 }

/**
 * 액션 알림에 응답한다 — 화면(PATCH /api/notifications)과 MCP(respond_notification)가 같은 길을 쓴다.
 * 라우트에서 옮겼다(2026-09-14).
 *
 * 응답 기록(resolvedAt, 「아직이요」는 snoozedUntil)을 `resolvedAt: null` 조건부 updateMany 로 먼저 선점해,
 * 더블클릭이나 두 탭에서 동시에 눌러도 부수효과(업무 완료 처리·지시자 알림)가
 * 두 번 일어나지 않게 한다.
 */
export async function respondToAction(
  userId: string,
  userName: string,
  notificationId: string,
  response: NotificationResponse
): Promise<ActionResult> {
  const notification = await prisma.notification.findFirst({
    where: { id: notificationId, userId },
  })
  if (!notification) return { error: "알림 없음", code: 404 }

  const action = NotificationActionSchema.safeParse(notification.actionType)
  if (!action.success) return { error: "응답할 수 있는 알림이 아닙니다", code: 400 }
  if (!ALLOWED_RESPONSES[action.data].includes(response)) {
    return { error: "이 알림에 허용되지 않는 응답입니다", code: 400 }
  }

  // 「아직이요」 — 닫지 않고 미룬다. 시각이 지나면 다시 응답을 기다리는 알림이 된다.
  if (response === "defer") {
    const now = new Date()
    const target = notification.entityId
      ? await prismaAll.task.findUnique({ where: { id: notification.entityId }, select: { deadline: true } })
      : null
    const snoozed = await prisma.notification.updateMany({
      where: { id: notificationId, userId, ...pendingActionWhere(now) },
      data: { snoozedUntil: snoozeUntil(target?.deadline ?? null, now), read: true },
    })
    return snoozed.count === 0 ? { ok: true, alreadyResolved: true } : { ok: true }
  }

  const claimed = await prisma.notification.updateMany({
    where: { id: notificationId, userId, resolvedAt: null },
    data: { resolvedAt: new Date(), read: true },
  })
  // 이미 응답한 알림 — 부수효과를 다시 일으키지 않고 조용히 성공 처리한다.
  if (claimed.count === 0) return { ok: true, alreadyResolved: true }

  const taskId = notification.entityId
  if (!taskId) return { ok: true }

  // 알림 받은 사람(담당 · 지시)의 응답 — 「참여자만」 업무도 찾는다
  const task = await prismaAll.task.findUnique({
    where: { id: taskId },
    select: { id: true, slug: true, name: true, instructorId: true, status: true },
  })
  if (!task) return { ok: true }

  if (response === "accept") {
    await notifyInstructor(
      task.instructorId,
      userId,
      "task_accepted",
      `업무 확인: ${task.name}`,
      `${userName}님이 #${task.slug} 업무를 확인했습니다.`,
      task.id
    )
    return { ok: true }
  }

  if (response === "confirm_done") {
    await prisma.$transaction([
      prisma.task.update({
        where: { id: task.id },
        data: { status: "DONE", workEnd: new Date(), ...completionPatch(task.status, "DONE") },
      }),
      prisma.checklist.updateMany({
        where: { taskId: task.id, done: false },
        data: { done: true },
      }),
    ])
    await resolveDoneTaskActions(task.id)
    // 체크리스트 일괄 체크는 완료에 딸린 것이라 따로 남기지 않는다
    await recordTaskEvents(task.id, userId, "notification", [{ field: "status", before: task.status, after: "DONE" }])
    await notifyInstructor(
      task.instructorId,
      userId,
      "task_status_changed",
      "업무 완료",
      `${userName}님이 #${task.slug} 업무를 완료했습니다.`,
      task.id
    )
    // 업무가 끝나면 그 대화에서 회사 지식을 뽑아 카드 갱신을 제안한다 (실패해도 완료는 그대로).
    // 화면과 MCP(respond_notification)가 모두 여기를 지난다. 순환 import 를 피하려고 필요할 때 불러온다.
    void import("@/lib/card-proposals").then((m) => m.proposeFromTaskSafe(task.id, { trigger: "task_done", userId }))
    void import("@/lib/record-proposals").then((m) => m.proposeRecordsFromTaskSafe(task.id, { userId }))
    return { ok: true, status: "DONE" }
  }

  return { ok: true }
}

async function notifyInstructor(
  instructorId: string,
  actorId: string,
  type: string,
  title: string,
  content: string,
  entityId: string
) {
  if (instructorId === actorId) return
  // 직접 만들지 않고 단일 진입점을 지난다 — 푸시도 여기서 함께 나간다.
  await createNotification(instructorId, type, title, content, entityId)
}

/**
 * 알림 생성 단일 진입점.
 *
 * `actionType` 을 주면 "응답이 필요한 알림"이 된다 — 사용자가 응답하기 전까지
 * 목록에서 지워지지 않고 남아, 화면이 대신 재촉한다 (인수인계 §4-2 잔상).
 *
 * 같은 대상(entityId)에 같은 액션이 이미 미해결로 떠 있으면 새로 만들지 않는다.
 * 채팅 재구성은 메시지마다 돌기 때문에, 막지 않으면 "완료로 표시할까요?"가 쌓인다.
 */
export async function createNotification(
  userId: string,
  type: string,
  title: string,
  content: string,
  entityId: string,
  actionType?: NotificationAction
) {
  // 시험 계정(lib/test-accounts.ts)은 알림을 받지 않고, 시험 계정이 한 일은 알림을 만들지 않는다
  if (actingAsTestAccount() || (await isTestAccount(userId))) return null
  if (actionType) {
    const pending = await prisma.notification.findFirst({
      where: { userId, entityId, actionType, resolvedAt: null },
      select: { id: true },
    })
    if (pending) return null
  }

  const notification = await prisma.notification.create({
    data: { userId, type, title, content, entityId, actionType: actionType ?? null },
  })

  // 탭이 닫혀 있어도 닿게 한다. 기다리지 않는다 — 푸시 서비스가 느리다고 업무 처리가
  // 함께 느려지면 안 되고, 실패해도 알림 행은 이미 만들어졌으므로 벨에서 보인다.
  // 응답 뒤(after)로 넘긴다 — 그냥 void 로 던지면 Vercel 이 응답 뒤 함수를 얼려 발송이 잘릴 수 있다.
  // 종류(채팅 · 업무 · 일정)를 끈 사람에게는 푸시만 가지 않는다 — 벨 행은 위에서 이미 만들었다(놓치지 않게).
  const href = notificationHref(type, entityId) ?? undefined
  runAfterResponse("notification-push", () => sendPushToUser(
    userId,
    {
      title,
      body: content,
      url: href,
      // 같은 대상의 알림은 기기에서 서로를 덮어쓴다 — 잠금화면에 같은 업무가 쌓이지 않게
      tag: `omnis:${entityId}`,
      // 방에서 나를 부른 글 — 그 방을 보고 있으면 띄우지 않는다(채팅 글과 같다)
      ...(type === "chat_mention" && href ? { roomPath: href } : {}),
    },
    categoryOfType(type)
  ))

  return notification
}

/**
 * 대상(entityId)에 걸린 미해결 액션 알림을 일괄 해소한다.
 * 사용자가 알림을 거치지 않고 업무 상세에서 직접 상태를 바꾼 경우,
 * 알림만 남아 계속 재촉하는 것을 막는다.
 */
export async function resolveActionsFor(entityId: string, actionType: NotificationAction) {
  await prisma.notification.updateMany({
    where: { entityId, actionType, resolvedAt: null },
    data: { resolvedAt: new Date() },
  })
}

/** 업무가 끝났다 — 떠 있는 완료 확인과 업무 수락을 모두 거둔다(담당자가 여럿이면 나머지 사람 것도). */
export async function resolveDoneTaskActions(taskId: string) {
  await Promise.all([resolveActionsFor(taskId, "confirm_done"), resolveActionsFor(taskId, "accept_task")])
}
