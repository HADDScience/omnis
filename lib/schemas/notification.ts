import { z } from "zod"
import { FEATURE_DONE_NOTIFY_TYPE, parseDoneEntityId } from "@/lib/feature-requests-shared"

/**
 * 알림 액션 단일 진실 소스 (SSOT).
 * 규칙 13 (omnis/CLAUDE.md): DB write · API 파싱 · UI 렌더가 모두 이 스키마를 경유한다.
 *
 * 설계 근거 (docs/인수인계-서비스개선.md §4-2):
 *   "문서로 가르치지 않는다 — 시스템이 행동을 유도한다."
 *   쓸 수 있는 도구는 순서·기본값·잔상 셋뿐. 여기서 담당하는 것은 **잔상**이다.
 *   응답하기 전까지 알림이 목록에서 사라지지 않아, 화면이 대신 재촉한다.
 */

/** 사용자의 명시적 응답이 필요한 알림 종류. Prisma `Notification.actionType` 과 동기화. */
export const NOTIFICATION_ACTION_VALUES = ["accept_task", "confirm_done"] as const
export const NotificationActionSchema = z.enum(NOTIFICATION_ACTION_VALUES)
export type NotificationAction = z.infer<typeof NotificationActionSchema>

/** 사용자가 알림에 보낼 수 있는 응답. */
export const NOTIFICATION_RESPONSE_VALUES = ["accept", "confirm_done", "defer"] as const
export const NotificationResponseSchema = z.enum(NOTIFICATION_RESPONSE_VALUES)
export type NotificationResponse = z.infer<typeof NotificationResponseSchema>

/**
 * 액션별로 허용되는 응답.
 * `accept_task` 에 거절이 없는 것은 운영 규칙(인수인계 §4-1 "업무 지시 시 담당자를 명확히 한다")
 * 때문이다 — 담당자는 이미 지시자가 확정했으므로 수락 여부가 아니라 확인 여부만 남는다.
 */
export const ALLOWED_RESPONSES: Record<NotificationAction, readonly NotificationResponse[]> = {
  accept_task: ["accept"],
  confirm_done: ["confirm_done", "defer"],
}

/** 액션 알림에 표시할 버튼. 순서대로 렌더된다. 첫 번째가 기본(primary) 액션. */
export const ACTION_BUTTONS: Record<
  NotificationAction,
  readonly { response: NotificationResponse; label: string; variant: "default" | "ghost" }[]
> = {
  accept_task: [{ response: "accept", label: "수락", variant: "default" }],
  confirm_done: [
    { response: "confirm_done", label: "완료로 표시", variant: "default" },
    { response: "defer", label: "아직이요", variant: "ghost" },
  ],
}

/** PATCH /api/notifications 요청 본문. 읽음 처리와 액션 응답을 한 엔드포인트에서 구분한다. */
export const NotificationPatchSchema = z.union([
  z.object({ readAll: z.literal(true) }),
  z.object({ id: z.string().min(1), response: NotificationResponseSchema }),
  z.object({ id: z.string().min(1) }),
])
export type NotificationPatch = z.infer<typeof NotificationPatchSchema>

interface ActionState {
  actionType: string | null
  resolvedAt: Date | string | null
  snoozedUntil: Date | string | null
}

/** 응답하지 않은 액션 알림인가(미룬 것 포함) — 지울 수 없다. 지우면 미룬 것을 다시 물을 수 없다. */
export function isUnresolvedAction(n: Pick<ActionState, "actionType" | "resolvedAt">): boolean {
  return n.actionType !== null && n.resolvedAt === null
}

/** 지금 응답을 재촉하는 알림인가 — 배지 · 강조 · 버튼. 「아직이요」로 미룬 동안은 빠진다. */
export function isPendingAction(n: ActionState, now = new Date()): boolean {
  return isUnresolvedAction(n) && (n.snoozedUntil === null || new Date(n.snoozedUntil) <= now)
}

/**
 * 알림이 가리키는 화면. 벨에서 누를 때와 푸시를 누를 때가 같은 곳으로 가야 하므로
 * 여기 한 곳에 둔다. 갈 곳이 없으면 null.
 */
export function notificationHref(type: string, entityId: string | null): string | null {
  if (!entityId) return null
  if (type.startsWith("task_")) return `/tasks/${entityId}?from=notification`
  // 발행 요청은 그 견적이 잡힌 채 세금계산서 등록을 연다 — 무엇을 올릴지 다시 찾지 않게
  // 사람끼리 방에서 나를 부른 글 — 그 방을 연다(참여자가 아니면 방이 404 다)
  if (type === "chat_mention") return `/chat/${entityId}`
  // 옴니스 대화를 공유 · 인계받았다 — 그 세션을 연다(공유가 풀렸으면 404 다, lib/omnis-session-share.ts)
  if (type === "chat_omnis_shared") return `/chat/${entityId}`
  if (type === "crm_invoice_request") return `/crm/invoices/new?quote=${entityId}`
  // 새 채용 지원서 — 그 지원서(채용 담당만 열린다, lib/hr/intake.ts). 담당이 없다는 알림은 담당을 고르는 곳으로
  if (type === "job_application") return `/omnis/applications/${entityId}`
  if (type === "job_application_unassigned") return "/admin/operations#hr-reviewers"
  // 앱 AI 기능 요청 — 관리 화면(lib/feature-requests.ts FEATURE_ADMIN_PATH)
  if (type === "feature_request") return "/settings/feature-requests"
  // 요청한 기능이 생겼다 — 관리자가 적은 써 볼 곳(entityId `<요청 id>:<경로>`, lib/feature-requests-shared.ts)
  if (type === FEATURE_DONE_NOTIFY_TYPE) return parseDoneEntityId(entityId)?.link ?? null
  // AI 비용 월 상한 80% · 100%(lib/ai-budget-alerts)
  if (type === "ai_budget") return "/settings/ai-budget"
  // 새 일정 — entityId 가 `YYYY-MM-DD:<일정 id>` 다(lib/notify-rules.ts calendarNotices). 캘린더의 그 날짜를 연다
  if (type === "calendar_event_added") {
    const day = /^(\d{4}-\d{2}-\d{2}):/.exec(entityId)?.[1]
    return day ? `/calendar?day=${day}` : "/calendar"
  }
  // 칼럼 검토는 홈페이지 관리 화면에서 한다(Omnis 밖)
  if (type.startsWith("column_")) return `${process.env.NEXT_PUBLIC_WEBSITE_ORIGIN ?? "https://haddscience.com"}/admin/column?draft=${entityId}`
  return null
}

/**
 * 종류별 푸시 켜고 끄기(마이 → 기기 알림). PATCH /api/notification-prefs 본문이자 GET 응답의 모양.
 * DB 는 NotificationPref(chatPush · taskPush · calendarPush). 종류 나눔은 lib/notify-rules.ts categoryOfType
 */
export const NotificationPrefsSchema = z.object({
  chat: z.boolean(),
  task: z.boolean(),
  calendar: z.boolean(),
})
export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>
export const NotificationPrefsPatchSchema = NotificationPrefsSchema.partial().refine(
  (v) => v.chat !== undefined || v.task !== undefined || v.calendar !== undefined,
  "바꿀 것이 없습니다",
)
