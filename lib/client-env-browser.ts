"use client"

import { currentAppVersion } from "@/lib/app-version"
import { describeUserAgent, sanitizeClientEnv, type ClientEnv } from "@/lib/client-env"

/**
 * 지금 이 기기의 사용 환경 — 문의 · 의견 보내기와 옴니스 「기능 요청 전달」 카드 [확인] 이 함께 보낸다.
 * 서버가 sanitizeClientEnv 로 다시 거르므로, 여기서 더 붙여도 허용 목록 밖은 저장되지 않는다.
 */
export function collectClientEnv(): ClientEnv | null {
  if (typeof window === "undefined") return null
  const nav = window.navigator as Navigator & { standalone?: boolean }
  const pwa = window.matchMedia?.("(display-mode: standalone)").matches === true || nav.standalone === true
  const vv = window.visualViewport
  const w = Math.round(vv?.width ?? window.innerWidth)
  const h = Math.round(vv?.height ?? window.innerHeight)
  return sanitizeClientEnv({
    ...describeUserAgent(nav.userAgent, { maxTouchPoints: nav.maxTouchPoints }),
    viewport: `${w}x${h}`,
    screen: `${window.screen.width}x${window.screen.height}`,
    dpr: window.devicePixelRatio,
    pwa,
    commit: currentAppVersion().commit ?? undefined,
    surface: pwa ? "pwa" : "web",
  })
}
