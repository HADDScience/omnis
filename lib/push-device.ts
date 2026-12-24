/**
 * 푸시 구독이 어떤 기기인지 가른다 — 휴대폰 · 태블릿 · PC 와 사람이 알아볼 이름.
 * 순수 함수다. 서버(구독 등록 · 백필)와 시험이 함께 쓴다. 결정: mydocs/plans/2026-12-24-push-device-routing.md
 *
 * iPadOS 는 기본으로 데스크톱 Safari 처럼 `Macintosh` 를 보고한다. userAgent 만으로는 Mac 과 구별되지 않아서,
 * 구독할 때 브라우저가 함께 보낸 터치 지점 수(navigator.maxTouchPoints)로 가른다. Mac 은 0, iPad 는 5 다.
 */

export type DeviceKind = "phone" | "tablet" | "desktop"

/** 구독할 때 브라우저가 함께 보내는 값. 백필처럼 값이 없으면 userAgent 만으로 가른다 */
export interface DeviceHints {
  maxTouchPoints?: number | null
  /** 홈 화면 앱(standalone)으로 열려 있는가 */
  standalone?: boolean | null
  /** 화면의 짧은 변(CSS px) — 안드로이드 폰과 태블릿을 가르는 보조값 */
  screenMin?: number | null
}

export interface DeviceInfo {
  kind: DeviceKind
  name: string
}

function browserOf(ua: string): string {
  if (/SamsungBrowser\//.test(ua)) return "삼성 인터넷"
  if (/Whale\//.test(ua)) return "웨일"
  if (/EdgA?\/|EdgiOS\//.test(ua)) return "Edge"
  if (/Firefox\/|FxiOS\//.test(ua)) return "Firefox"
  if (/OPR\//.test(ua)) return "Opera"
  if (/Chrome\/|CriOS\//.test(ua)) return "Chrome"
  if (/Safari\//.test(ua)) return "Safari"
  return "브라우저"
}

/**
 * iOS · iPadOS 에서 웹 푸시는 홈 화면에 추가한 앱에서만 된다(16.4+). 그래서 구독이 있는 iPhone 은
 * standalone 값이 없어도(백필) 홈 화면 앱으로 본다. 홈 화면 앱은 Safari 엔진이라 「Safari 앱」 이라 부른다.
 */
const IOS_APP = "Safari 앱"

export function classifyDevice(userAgent: string | null | undefined, hints: DeviceHints = {}): DeviceInfo {
  const ua = userAgent ?? ""
  const touch = hints.maxTouchPoints ?? null

  if (/iPhone|iPod/.test(ua)) return { kind: "phone", name: `iPhone · ${IOS_APP}` }
  if (/iPad/.test(ua)) return { kind: "tablet", name: `iPad · ${IOS_APP}` }
  // iPadOS 의 데스크톱 모드 — Macintosh 로 보고하지만 터치 지점이 있다
  if (/Macintosh/.test(ua) && touch !== null && touch > 1) return { kind: "tablet", name: `iPad · ${IOS_APP}` }

  if (/Android/.test(ua)) {
    const browser = browserOf(ua)
    // 안드로이드 태블릿 브라우저는 userAgent 에서 Mobile 을 뺀다. 화면 짧은 변 600px 이상도 태블릿으로 본다
    const tablet = !/Mobile/.test(ua) || (hints.screenMin != null && hints.screenMin >= 600)
    return tablet ? { kind: "tablet", name: `Android 태블릿 · ${browser}` } : { kind: "phone", name: `Android 폰 · ${browser}` }
  }

  const browser = browserOf(ua)
  if (/Macintosh|Mac OS X/.test(ua)) return { kind: "desktop", name: `Mac · ${browser}` }
  if (/Windows/.test(ua)) return { kind: "desktop", name: `Windows · ${browser}` }
  if (/CrOS/.test(ua)) return { kind: "desktop", name: `Chromebook · ${browser}` }
  if (/Linux/.test(ua)) return { kind: "desktop", name: `Linux · ${browser}` }
  return { kind: "desktop", name: ua ? `알 수 없는 기기 · ${browser}` : "알 수 없는 기기" }
}

/** 화면에 보일 종류 이름 */
export const DEVICE_KIND_LABEL: Record<DeviceKind, string> = {
  phone: "휴대폰",
  tablet: "태블릿",
  desktop: "PC",
}

export function isDeviceKind(v: unknown): v is DeviceKind {
  return v === "phone" || v === "tablet" || v === "desktop"
}
