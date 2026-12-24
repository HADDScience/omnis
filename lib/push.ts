/**
 * 웹 푸시 발송.
 *
 * 알림은 `Notification` 행으로 쌓이지만, 지금까지 사람에게 닿는 길은 벨의 15초 폴링뿐이었다 —
 * **탭이 열려 있고 보이는 동안에만** 보인다. 여기가 탭이 닫혀 있어도 닿는 두 번째 길이다.
 *
 * 필요한 환경변수 — 하나라도 없으면 푸시는 건너뛴다. 알림 자체는 그대로 만들어진다.
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY  브라우저가 구독할 때 쓰는 공개 키 (번들에 실린다)
 *   VAPID_PRIVATE_KEY             서명용 비밀 키
 *   VAPID_SUBJECT                 mailto: 또는 https: — 푸시 서비스가 문제 시 연락할 곳
 */
import { appendFile } from "node:fs/promises"
import webpush from "web-push"

import { prisma } from "@/lib/db"
import { PREF_FIELD, pushAllowed, type NotifyCategory } from "@/lib/notify-rules"
import { deliverInOrder, routeDevices, type Attempt } from "@/lib/push-routing"
import { recordServerUiEvents, uiMetricsServerEnabled } from "@/lib/ui-metrics/server"
import { pushSendAllowed } from "@/lib/push-env"
import { actingAsTestAccount, isTestAccount, withoutTestAccounts } from "@/lib/test-accounts"

export function pushConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY &&
      process.env.VAPID_PRIVATE_KEY &&
      process.env.VAPID_SUBJECT
  )
}

let configured = false

function configure() {
  if (configured) return
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT!,
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!
  )
  configured = true
}

export interface PushPayload {
  title: string
  body?: string
  /** 알림을 눌렀을 때 열 앱 내부 경로. basePath 는 service worker 가 붙인다. */
  url?: string
  /** 같은 tag 는 기기에서 서로를 덮어쓴다 — 같은 업무 알림이 쌓이지 않게 한다. */
  tag?: string
  /** 같은 tag 로 덮어쓸 때도 다시 울린다(채팅 — 같은 방의 새 글) */
  renotify?: boolean
  /** 이 알림이 가리키는 방 주소. 그 주소를 포커스된 창이 보고 있으면 service worker 가 띄우지 않는다 */
  roomPath?: string
  /** 기기가 꺼져 있을 때 푸시 서비스가 들고 있는 시간(초). 없으면 채팅 1시간 · 그 밖 24시간 */
  ttl?: number
}

/** 이 사람들 중 이 종류의 푸시를 끈 사람 — 행이 없으면 켜짐이라 끈 행만 읽는다 */
export async function pushOffUserIds(userIds: string[], category: NotifyCategory): Promise<Set<string>> {
  if (userIds.length === 0) return new Set()
  const rows = await prisma.notificationPref.findMany({
    where: { userId: { in: userIds }, [PREF_FIELD[category]]: false },
    select: { userId: true, chatPush: true, taskPush: true, calendarPush: true },
  })
  return new Set(rows.filter((r) => !pushAllowed(r, category)).map((r) => r.userId))
}

export type PushResult = { sent: number; removed: number; skipped?: "unconfigured" | "dry_run" | "pref_off" | "not_production" }

/**
 * 한 사람에게 보낸다 — 기기 하나로(쓰는 기기, 없으면 우선순위 첫 기기 · lib/push-routing.ts). category 를 주면 그 사람의 종류 설정을 먼저 본다 — 끈 종류면 보내지 않는다
 * (벨 행은 호출한 쪽이 이미 만들었다. 끄면 푸시만 멈춘다).
 *
 * 404·410 은 그 구독이 죽었다는 푸시 서비스의 통보다 (브라우저 재설치 · 알림 끔 · 만료).
 * 그때 지우고(사유 · 시각은 PushSubscriptionRemoval) 다음 순위 기기로 넘긴다 — iOS 는 한동안 앱을
 * 열지 않으면 구독을 버리므로 특히 자주 일어난다.
 *
 * 실패는 던지지 않는다. 푸시가 안 갔다고 알림 생성이나 업무 처리가 막히면 안 된다.
 */
export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
  category: NotifyCategory | null = null
): Promise<PushResult> {
  // 시험 계정에는 푸시를 보내지 않는다(lib/test-accounts.ts)
  if (actingAsTestAccount() || (await isTestAccount(userId))) return { sent: 0, removed: 0 }
  if (category && (await pushOffUserIds([userId], category)).has(userId)) {
    await recordPush([userId], payload, category, "pref_off")
    return { sent: 0, removed: 0, skipped: "pref_off" }
  }
  return deliverPush([userId], payload, category)
}

/**
 * 여러 사람에게 같은 내용을 보낸다 — 받는 사람을 이미 거른 채로 부른다(종류 설정은 보지 않는다).
 * 사람 수와 상관없이 구독 질의는 한 번이고, 발송만 병렬이다. 전사방 글 하나에 수십 명이어도 같다.
 */
export async function deliverPush(
  userIds: string[],
  payload: PushPayload,
  category: NotifyCategory | null = null,
  /** 설정의 기기별 「시험」 — 순서 규칙을 건너뛰고 그 사람의 그 기기 하나로만 */
  opts: { deviceId?: string } = {}
): Promise<PushResult> {
  // 시험 계정은 받지 않고, 시험 계정이 한 일은 푸시를 만들지 않는다(lib/test-accounts.ts)
  if (actingAsTestAccount()) return { sent: 0, removed: 0 }
  const ids = await withoutTestAccounts([...new Set(userIds)])
  if (ids.length === 0) return { sent: 0, removed: 0 }
  if (process.env.PUSH_DRY_RUN === "1") {
    await recordPush(ids, payload, category, "dry_run")
    return { sent: 0, removed: 0, skipped: "dry_run" }
  }
  if (!pushConfigured()) {
    await recordPush(ids, payload, category, "unconfigured")
    return { sent: 0, removed: 0, skipped: "unconfigured" }
  }
  // 운영이 아니면(로컬 · 미리보기 · 복제 DB) 키와 구독이 있어도 보내지 않는다 — lib/push-env.ts
  if (!pushSendAllowed()) {
    await recordPush(ids, payload, category, "not_production")
    return { sent: 0, removed: 0, skipped: "not_production" }
  }

  // 기기 고르기 — 쓰는 기기 하나, 없으면 우선순위 첫 기기 하나. 실패하면 다음 순위로(lib/push-routing.ts)
  const [allSubscriptions, presences] = await Promise.all([
    prisma.pushSubscription.findMany({ where: { userId: { in: ids } } }),
    prisma.pushPresence.findMany({ where: { userId: { in: ids } } }),
  ])
  const now = new Date()
  const presenceOf = new Map(presences.map((p) => [p.userId, p]))
  const routes = ids.map((userId) => {
    const mine = allSubscriptions.filter((s) => s.userId === userId)
    if (opts.deviceId) return { userId, route: { mode: "priority" as const, queue: mine.filter((s) => s.id === opts.deviceId) } }
    return { userId, route: routeDevices(mine, presenceOf.get(userId), now) }
  })
  await recordPush(ids, payload, category, "sent", routes.reduce((n, r) => n + Math.min(1, r.route.queue.length), 0))
  if (routes.every((r) => r.route.queue.length === 0)) return { sent: 0, removed: 0 }

  configure()
  const { ttl: payloadTtl, ...content } = payload
  // 채팅은 방 종류별로 payload 가 TTL 을 정한다(notify-rules chatPushTtl). 정하지 않았으면 채팅 1시간 · 업무 · 일정 하루
  const TTL = payloadTtl ?? (category === "chat" ? 60 * 60 : 60 * 60 * 24)
  // 시범 운영 측정 — 기기가 받은 때 · 연 때를 이 시각과 견준다(public/sw.js). 숫자 두 개뿐이다
  const metrics = uiMetricsServerEnabled() ? { sentAt: Date.now(), sha: process.env.VERCEL_GIT_COMMIT_SHA || "dev" } : {}

  type Sub = (typeof allSubscriptions)[number]
  let sent = 0
  let removed = 0
  const sentByUser = new Map<string, number>()
  // 사람끼리는 나란히, 한 사람의 기기는 순서대로 하나씩
  await Promise.all(
    routes.map(async ({ userId, route }) => {
      if (route.queue.length === 0) return
      const result = await deliverInOrder(route.queue, (sub: Sub) =>
        webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          // sid — 기기가 받았다고 알릴 때 어느 구독인지(/api/push/received). 구독 id 라 endpoint · 키는 싣지 않는다
          JSON.stringify({ ...content, ...metrics, sid: sub.id }),
          { TTL, timeout: 10_000 }
        ).then(() => undefined)
      )
      if (result.delivered) {
        sent += 1
        sentByUser.set(userId, 1)
      }
      removed += await recordAttempts(result.attempts, now)
    })
  )

  // 받아 간 기기가 없는 사람은 남기지 않는다 — 수신율의 분모는 푸시 서비스가 받아 간 기기 수다
  await recordServerUiEvents([...sentByUser].map(([userId, value]) => ({ userId, name: "push_sent", value })), "/push")

  return { sent, removed }
}

type AttemptSub = { id: string; userId: string; endpoint: string; deviceKind: string | null; deviceName: string | null; createdAt: Date }

/**
 * 시도마다 구독에 마지막 성공 · 실패를 남긴다. 404 · 410 은 푸시 서비스가 「이 구독은 죽었다」고 알린 것이라
 * 지우고, 지운 사유 · 시각을 PushSubscriptionRemoval 에 남긴다(endpoint 는 도메인만). 지운 수를 돌려준다.
 * 실패는 던지지 않는다 — 기록 때문에 발송 결과가 바뀌면 안 된다.
 */
async function recordAttempts(attempts: Attempt<AttemptSub>[], at: Date): Promise<number> {
  let removed = 0
  for (const a of attempts) {
    const sub = a.device
    try {
      if (a.ok) {
        await prisma.pushSubscription.update({ where: { id: sub.id }, data: { lastSuccessAt: at } })
      } else if (a.gone) {
        await prisma.$transaction([
          prisma.pushSubscriptionRemoval.create({
            data: {
              userId: sub.userId,
              deviceKind: sub.deviceKind,
              deviceName: sub.deviceName,
              endpointHost: hostOf(sub.endpoint),
              reason: a.reason!,
              subscribedAt: sub.createdAt,
            },
          }),
          prisma.pushSubscription.deleteMany({ where: { id: sub.id } }),
        ])
        removed += 1
      } else {
        await prisma.pushSubscription.update({
          where: { id: sub.id },
          data: { lastFailureAt: at, lastFailureReason: a.reason },
        })
        console.error("[push] 발송 실패 — 다음 기기로", { host: hostOf(sub.endpoint), reason: a.reason })
      }
    } catch (err) {
      console.error("[push] 발송 기록 실패", { reason: a.reason, err: (err as Error).message })
    }
  }
  return removed
}

/** endpoint 의 도메인만 — 로그 · 기록에 endpoint 전체를 남기지 않는다 */
export function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host
  } catch {
    return "unknown"
  }
}

/**
 * 발송 기록 — 「누구에게 무엇이 나갔는가」. 실제 수신은 브라우저 자동화로 보기 어려워 이것으로 검증한다.
 *   PUSH_LOG_FILE=<경로>  한 사람에 한 줄(JSON)씩 덧붙인다 — 검증 스크립트가 읽는다
 *   PUSH_DRY_RUN=1        푸시 서비스에 보내지 않고 기록만 한다. 로컬 DB 는 운영 스냅샷이라 실제 구독이 들어 있다
 */
async function recordPush(
  userIds: string[],
  payload: PushPayload,
  category: NotifyCategory | null,
  outcome: "sent" | "dry_run" | "unconfigured" | "pref_off" | "not_production",
  devices?: number
) {
  const file = process.env.PUSH_LOG_FILE
  if (!file && outcome !== "dry_run" && outcome !== "not_production") return
  const at = new Date().toISOString()
  const lines = userIds.map((userId) =>
    JSON.stringify({ at, userId, category, outcome, title: payload.title, body: payload.body, tag: payload.tag, url: payload.url, roomPath: payload.roomPath, devices })
  )
  if (!file) {
    console.info(`[push:${outcome}] ${userIds.length}명 · ${category ?? "-"} · ${payload.title}`)
    return
  }
  await appendFile(file, lines.join("\n") + "\n").catch((err) => console.error("[push] 기록 실패", err))
}
