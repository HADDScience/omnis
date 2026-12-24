/**
 * 푸시를 어느 기기로 보낼지 — 카카오톡처럼 「쓰고 있는 기기 하나, 없으면 우선순위 첫 기기 하나」.
 * 순수 함수다(DB · 네트워크 없음). 발송은 lib/push.ts 가 이 규칙으로 한다. 결정: mydocs/plans/2026-12-24-push-device-routing.md
 *
 * 1. 쓰고 있는 기기가 있으면 그 기기에만 보낸다. 「쓰고 있다」 = 옴니스 창이 화면에 보이고 포커스된 채로
 *    최근 ACTIVE_WINDOW_MS 안에 입력이 있었다(components/push-presence.tsx 가 그때만 신호를 보내고,
 *    가려지거나 잠기면 신호를 지운다).
 * 2. 쓰고 있는 기기가 없으면 우선순위 첫 기기 하나에만 보낸다.
 *    기본 순서: 가장 최근에 등록 · 사용한 휴대폰 → 태블릿 → 다른 휴대폰 → PC. 사람이 정한 순서(rank)가 있으면 그것이 먼저다.
 * 3. 그 기기로 보내다 실패하면(404 · 410 · 403 · 시간 초과 · 그 밖의 오류) 다음 순위로 넘긴다.
 */

import type { DeviceKind } from "@/lib/push-device"

/**
 * 「쓰는 중」 으로 보는 시간 — 3분.
 * 신호는 입력이 있을 때 1분에 한 번까지 간다(PRESENCE_PING_MS). 그래서 서버의 activeAt 은 실제 마지막 입력보다
 * 최대 1분 늦다. 3분이면 「마지막 입력이 2~3분 안」 이라는 뜻이고, 신호 하나가 빠져도(네트워크) 끊기지 않는다.
 * 5분은 자리를 뜬 사람의 폰을 너무 오래 조용하게 두고, 2분은 신호 하나만 늦어도 읽는 중인 PC 에서 폰이 울린다.
 * 화면을 가리거나 잠그면 이 시간을 기다리지 않고 곧바로 쓰는 중이 아니게 된다(신호 삭제).
 */
export const ACTIVE_WINDOW_MS = 3 * 60_000

export interface RoutableDevice {
  id: string
  endpoint: string
  deviceKind: string | null
  rank: number | null
  enabled: boolean
  createdAt: Date
  lastUsedAt: Date | null
}

export interface PresenceSignal {
  activeAt: Date
  endpoint: string | null
}

const KIND_OF = (d: RoutableDevice): DeviceKind =>
  d.deviceKind === "phone" || d.deviceKind === "tablet" ? d.deviceKind : "desktop"

/** 등록과 사용 중 늦은 쪽 — 「가장 최근에 등록 · 사용한」 */
const recency = (d: RoutableDevice) => Math.max(d.createdAt.getTime(), d.lastUsedAt?.getTime() ?? 0)
const byRecency = (a: RoutableDevice, b: RoutableDevice) => recency(b) - recency(a) || a.id.localeCompare(b.id)

/** 기본 순서: 가장 최근 휴대폰 → 태블릿(최근 순) → 다른 휴대폰(최근 순) → PC(최근 순) */
export function defaultDeviceOrder<D extends RoutableDevice>(devices: D[]): D[] {
  const phones = devices.filter((d) => KIND_OF(d) === "phone").sort(byRecency)
  const tablets = devices.filter((d) => KIND_OF(d) === "tablet").sort(byRecency)
  const desktops = devices.filter((d) => KIND_OF(d) === "desktop").sort(byRecency)
  return [...phones.slice(0, 1), ...tablets, ...phones.slice(1), ...desktops]
}

/**
 * 받는 순서. 끈 기기는 뺀다. 사람이 순서를 정한 기기(rank)가 먼저 rank 순으로, 그 뒤에 순서를 정하지 않은
 * 기기(새로 등록한 기기)가 기본 순서로 온다.
 */
export function orderDevices<D extends RoutableDevice>(devices: D[]): D[] {
  const on = devices.filter((d) => d.enabled)
  const base = defaultDeviceOrder(on)
  const pos = new Map(base.map((d, i) => [d.id, i]))
  const ranked = on
    .filter((d) => d.rank !== null)
    .sort((a, b) => a.rank! - b.rank! || pos.get(a.id)! - pos.get(b.id)!)
  const unranked = base.filter((d) => d.rank === null)
  return [...ranked, ...unranked]
}

export function isPresenceActive(presence: PresenceSignal | null | undefined, now: Date): boolean {
  if (!presence) return false
  const age = now.getTime() - presence.activeAt.getTime()
  return age >= -60_000 && age < ACTIVE_WINDOW_MS
}

export type RouteMode =
  /** 쓰고 있는 기기로 — 실패하면 우선순위로 넘긴다 */
  | "active"
  /** 쓰고 있는 기기가 없어 우선순위 첫 기기로 */
  | "priority"
  /** 구독하지 않은(또는 끈) 기기에서 쓰는 중 — 그 화면의 벨 · 안읽음에서 본다. 아무 기기로도 보내지 않는다 */
  | "active_unsubscribed"
  /** 받을 기기가 없다 */
  | "none"

export interface Route<D> {
  mode: RouteMode
  /** 앞에서부터 하나씩 시도하고 처음 성공한 기기에서 멈춘다 */
  queue: D[]
}

export function routeDevices<D extends RoutableDevice>(
  devices: D[],
  presence: PresenceSignal | null | undefined,
  now: Date
): Route<D> {
  const ordered = orderDevices(devices)
  if (isPresenceActive(presence, now)) {
    const current = presence!.endpoint ? ordered.find((d) => d.endpoint === presence!.endpoint) : undefined
    if (!current) return { mode: "active_unsubscribed", queue: [] }
    return { mode: "active", queue: [current, ...ordered.filter((d) => d !== current)] }
  }
  return { mode: ordered.length > 0 ? "priority" : "none", queue: ordered }
}

// ─── 실패 넘김 ───────────────────────────────────────────

export type FailureReason = "gone_404" | "gone_410" | "403" | "timeout" | `error:${string}`

/** web-push 가 던진 오류를 실패 사유로. 404 · 410 은 구독이 죽었다는 뜻이라 지운다(gone) */
export function classifyPushError(err: unknown): { gone: boolean; reason: FailureReason } {
  const e = err as { statusCode?: number; code?: string; message?: string } | null
  const status = e?.statusCode
  if (status === 404) return { gone: true, reason: "gone_404" }
  if (status === 410) return { gone: true, reason: "gone_410" }
  if (status === 403) return { gone: false, reason: "403" }
  const code = e?.code ?? ""
  if (/TIMEDOUT|ETIME/i.test(code) || /timeout|timed out/i.test(e?.message ?? "")) return { gone: false, reason: "timeout" }
  return { gone: false, reason: `error:${status ?? (code || "unknown")}` }
}

export interface Attempt<D> {
  device: D
  ok: boolean
  reason?: FailureReason
  gone?: boolean
}

/**
 * 순서대로 하나씩 보내고 처음 성공한 기기에서 멈춘다. send 가 던지면 실패로 적고 다음 기기로 간다.
 * 던지지 않는다 — 결과는 attempts 에 다 담긴다.
 */
export async function deliverInOrder<D>(
  queue: D[],
  send: (device: D) => Promise<void>
): Promise<{ delivered: D | null; attempts: Attempt<D>[] }> {
  const attempts: Attempt<D>[] = []
  for (const device of queue) {
    try {
      await send(device)
      attempts.push({ device, ok: true })
      return { delivered: device, attempts }
    } catch (err) {
      const { gone, reason } = classifyPushError(err)
      attempts.push({ device, ok: false, gone, reason })
    }
  }
  return { delivered: null, attempts }
}
