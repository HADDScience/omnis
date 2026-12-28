/** 알림 기기 선택 규칙 · 기기 판별. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { classifyDevice } from "@/lib/push-device"
import {
  ACTIVE_WINDOW_MS,
  classifyPushError,
  defaultDeviceOrder,
  deliverInOrder,
  isPresenceActive,
  orderDevices,
  routeDevices,
  type RoutableDevice,
} from "@/lib/push-routing"

const NOW = new Date("2026-12-24T12:00:00Z")
const ago = (ms: number) => new Date(NOW.getTime() - ms)
const DAY = 86_400_000

function dev(id: string, kind: string | null, over: Partial<RoutableDevice> = {}): RoutableDevice {
  return { id, endpoint: `ep-${id}`, deviceKind: kind, rank: null, enabled: true, createdAt: ago(30 * DAY), lastUsedAt: null, ...over }
}
const ids = (ds: { id: string }[]) => ds.map((d) => d.id)

// ─── 기본 순서 ───

test("기본 순서: 최근 휴대폰 → 태블릿 → 다른 휴대폰 → PC", () => {
  const devices = [
    dev("mac", "desktop", { lastUsedAt: ago(1000) }),
    dev("old-phone", "phone", { createdAt: ago(60 * DAY) }),
    dev("ipad", "tablet", { createdAt: ago(10 * DAY) }),
    dev("new-phone", "phone", { createdAt: ago(1 * DAY) }),
  ]
  assert.deepEqual(ids(defaultDeviceOrder(devices)), ["new-phone", "ipad", "old-phone", "mac"])
})

test("기본 순서: 휴대폰의 최근 = 등록과 사용 중 늦은 쪽", () => {
  const devices = [
    dev("registered-late", "phone", { createdAt: ago(2 * DAY) }),
    dev("used-now", "phone", { createdAt: ago(90 * DAY), lastUsedAt: ago(60_000) }),
  ]
  assert.deepEqual(ids(defaultDeviceOrder(devices)), ["used-now", "registered-late"])
})

test("기본 순서: 종류를 모르는 구독(백필 전)은 PC 자리에 선다", () => {
  assert.deepEqual(ids(defaultDeviceOrder([dev("unknown", null), dev("phone", "phone")])), ["phone", "unknown"])
})

test("기본 순서: 휴대폰이 없으면 태블릿이 첫째, PC 는 최근 순", () => {
  const devices = [dev("pc-old", "desktop", { lastUsedAt: ago(DAY) }), dev("pc-new", "desktop", { lastUsedAt: ago(1000) }), dev("tab", "tablet")]
  assert.deepEqual(ids(defaultDeviceOrder(devices)), ["tab", "pc-new", "pc-old"])
})

// ─── 사람이 정한 순서 · 끄기 ───

test("사람이 정한 순서가 기본 순서보다 먼저다", () => {
  const devices = [dev("phone", "phone", { rank: 1 }), dev("mac", "desktop", { rank: 0 }), dev("ipad", "tablet", { rank: 2 })]
  assert.deepEqual(ids(orderDevices(devices)), ["mac", "phone", "ipad"])
})

test("순서를 정한 뒤 새로 등록한 기기는 정한 기기들 뒤에 기본 순서로 붙는다", () => {
  const devices = [dev("mac", "desktop", { rank: 0 }), dev("phone", "phone", { rank: 1 }), dev("new-ipad", "tablet"), dev("new-pc", "desktop")]
  assert.deepEqual(ids(orderDevices(devices)), ["mac", "phone", "new-ipad", "new-pc"])
})

test("끈 기기는 순서에서 빠진다", () => {
  const devices = [dev("phone", "phone", { enabled: false }), dev("mac", "desktop")]
  assert.deepEqual(ids(orderDevices(devices)), ["mac"])
})

// ─── 쓰는 기기 ───

test("쓰는 기기 있음: 그 기기가 맨 앞, 나머지는 실패 넘김용으로만 뒤에", () => {
  const devices = [dev("phone", "phone"), dev("mac", "desktop")]
  const r = routeDevices(devices, { activeAt: ago(30_000), endpoint: "ep-mac" }, NOW)
  assert.equal(r.mode, "active")
  assert.deepEqual(ids(r.queue), ["mac", "phone"])
})

test("쓰는 기기 없음(신호 없음): 우선순위 첫 기기부터", () => {
  const r = routeDevices([dev("mac", "desktop"), dev("phone", "phone")], null, NOW)
  assert.equal(r.mode, "priority")
  assert.deepEqual(ids(r.queue), ["phone", "mac"])
})

test("신호가 ACTIVE_WINDOW_MS 만큼 지나면 쓰는 중이 아니다 — 경계 바로 앞은 쓰는 중", () => {
  const devices = [dev("phone", "phone"), dev("mac", "desktop")]
  assert.equal(routeDevices(devices, { activeAt: ago(ACTIVE_WINDOW_MS - 1), endpoint: "ep-mac" }, NOW).mode, "active")
  const stale = routeDevices(devices, { activeAt: ago(ACTIVE_WINDOW_MS), endpoint: "ep-mac" }, NOW)
  assert.equal(stale.mode, "priority")
  assert.deepEqual(ids(stale.queue), ["phone", "mac"])
})

test("N 은 2~5분 사이(3분)", () => {
  assert.ok(ACTIVE_WINDOW_MS >= 2 * 60_000 && ACTIVE_WINDOW_MS <= 5 * 60_000)
})

test("구독하지 않은 기기에서 쓰는 중이면 아무 기기로도 보내지 않는다", () => {
  const devices = [dev("phone", "phone"), dev("mac", "desktop")]
  assert.deepEqual(routeDevices(devices, { activeAt: ago(0), endpoint: null }, NOW), { mode: "active_unsubscribed", queue: [] })
  assert.deepEqual(routeDevices(devices, { activeAt: ago(0), endpoint: "ep-gone" }, NOW), { mode: "active_unsubscribed", queue: [] })
})

test("쓰는 기기를 꺼 두었으면 그 기기로도, 다른 기기로도 보내지 않는다", () => {
  const devices = [dev("phone", "phone"), dev("mac", "desktop", { enabled: false })]
  assert.equal(routeDevices(devices, { activeAt: ago(0), endpoint: "ep-mac" }, NOW).mode, "active_unsubscribed")
})

test("기기가 하나도 없으면 none", () => {
  assert.deepEqual(routeDevices([], null, NOW), { mode: "none", queue: [] })
  assert.equal(routeDevices([dev("p", "phone", { enabled: false })], null, NOW).mode, "none")
})

test("기기 시계가 조금 앞선 신호(미래 1분 이내)는 쓰는 중, 그보다 먼 미래는 무시", () => {
  assert.equal(isPresenceActive({ activeAt: new Date(NOW.getTime() + 30_000), endpoint: null }, NOW), true)
  assert.equal(isPresenceActive({ activeAt: new Date(NOW.getTime() + 10 * 60_000), endpoint: null }, NOW), false)
})

// ─── 실패 넘김 ───

const httpErr = (statusCode: number) => Object.assign(new Error(`HTTP ${statusCode}`), { statusCode })

test("첫 기기가 성공하면 다음 기기는 시도하지 않는다", async () => {
  const tried: string[] = []
  const r = await deliverInOrder(["a", "b", "c"], async (d) => void tried.push(d))
  assert.equal(r.delivered, "a")
  assert.deepEqual(tried, ["a"])
})

test("410 · 404 · 403 · 시간 초과면 다음 순위로 넘긴다", async () => {
  for (const [err, reason, gone] of [
    [httpErr(410), "gone_410", true],
    [httpErr(404), "gone_404", true],
    [httpErr(403), "403", false],
    [Object.assign(new Error("socket hang up"), { code: "ETIMEDOUT" }), "timeout", false],
  ] as const) {
    const tried: string[] = []
    const r = await deliverInOrder(["first", "second"], async (d) => {
      tried.push(d)
      if (d === "first") throw err
    })
    assert.equal(r.delivered, "second", reason)
    assert.deepEqual(tried, ["first", "second"])
    assert.deepEqual(r.attempts[0], { device: "first", ok: false, reason, gone })
  }
})

test("모두 실패하면 delivered 는 null 이고 시도는 다 남는다", async () => {
  const r = await deliverInOrder(["a", "b"], async () => {
    throw httpErr(500)
  })
  assert.equal(r.delivered, null)
  assert.deepEqual(r.attempts.map((a) => a.reason), ["error:500", "error:500"])
})

test("오류 분류: 404 · 410 만 구독 삭제(gone), 나머지는 남긴다", () => {
  assert.equal(classifyPushError(httpErr(410)).gone, true)
  assert.equal(classifyPushError(httpErr(404)).gone, true)
  assert.equal(classifyPushError(httpErr(403)).gone, false)
  assert.equal(classifyPushError(httpErr(429)).reason, "error:429")
  assert.equal(classifyPushError(new Error("Request timed out")).reason, "timeout")
  assert.equal(classifyPushError(null).reason, "error:unknown")
})

// ─── 기기 판별 ───

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  ipadLegacy: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
  androidPhone: "Mozilla/5.0 (Linux; Android 15; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidTab: "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  samsung: "Mozilla/5.0 (Linux; Android 15; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
  winEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
}

test("iPhone 은 휴대폰 · Safari 앱", () => {
  assert.deepEqual(classifyDevice(UA.iphone, { maxTouchPoints: 5, standalone: true }), { kind: "phone", name: "iPhone · Safari 앱" })
  assert.equal(classifyDevice(UA.iphone).kind, "phone") // 백필(값 없음)
})

test("iPad: Macintosh 로 보고해도 터치 지점이 있으면 태블릿", () => {
  assert.deepEqual(classifyDevice(UA.macSafari, { maxTouchPoints: 5 }), { kind: "tablet", name: "iPad · Safari 앱" })
  assert.equal(classifyDevice(UA.ipadLegacy).kind, "tablet")
})

test("Mac Safari: 터치 지점 0 이거나 값이 없으면 PC (iPad 로 오판하지 않는다)", () => {
  assert.deepEqual(classifyDevice(UA.macSafari, { maxTouchPoints: 0 }), { kind: "desktop", name: "Mac · Safari" })
  assert.deepEqual(classifyDevice(UA.macSafari), { kind: "desktop", name: "Mac · Safari" })
  assert.equal(classifyDevice(UA.macSafari, { maxTouchPoints: 1 }).kind, "desktop")
})

test("Mac Chrome · Windows Edge 는 PC", () => {
  assert.deepEqual(classifyDevice(UA.macChrome), { kind: "desktop", name: "Mac · Chrome" })
  assert.deepEqual(classifyDevice(UA.winEdge), { kind: "desktop", name: "Windows · Edge" })
})

test("Android: Mobile 이 있으면 폰, 없거나 화면 짧은 변 600 이상이면 태블릿", () => {
  assert.deepEqual(classifyDevice(UA.androidPhone), { kind: "phone", name: "Android 폰 · Chrome" })
  assert.deepEqual(classifyDevice(UA.androidTab), { kind: "tablet", name: "Android 태블릿 · Chrome" })
  assert.equal(classifyDevice(UA.androidPhone, { screenMin: 800 }).kind, "tablet")
  assert.deepEqual(classifyDevice(UA.samsung, { screenMin: 384 }), { kind: "phone", name: "Android 폰 · 삼성 인터넷" })
})

test("userAgent 가 없으면 알 수 없는 PC", () => {
  assert.deepEqual(classifyDevice(null), { kind: "desktop", name: "알 수 없는 기기" })
})
