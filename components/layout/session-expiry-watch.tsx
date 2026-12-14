"use client"

import { useEffect } from "react"
import { toast } from "sonner"
import { BASE_PATH } from "@/lib/base-path"
import { loginPath } from "@/lib/login-return"
import { createSessionExpiryGate, sessionIsEmpty, shouldProbeSession } from "@/lib/session-expiry"

/** 알림을 읽을 틈 — 그 뒤 로그인 화면으로 */
const MOVE_DELAY_MS = 1200

/**
 * 셸 안에서 부른 앱 API 가 401 이면 세션을 물어보고, 비었으면 「로그인이 만료됐습니다」 뒤 로그인 화면으로 한 번 보낸다.
 * 로그인하면 callbackUrl 로 보던 화면에 돌아온다. 화면마다 fetch 를 고치지 않도록 셸에서 fetch 를 한 번 감싼다(lib/session-expiry.ts).
 * 응답은 그대로 부른 쪽에 돌려준다 — 부른 쪽의 되돌리기(보드의 낙관적 이동 등)는 그대로 돈다.
 */
export function SessionExpiryWatch() {
  useEffect(() => {
    const original = window.fetch
    const gate = createSessionExpiryGate(
      async () => {
        const res = await original(`${BASE_PATH}/api/auth/session`, { cache: "no-store", credentials: "same-origin" })
        if (!res.ok) return false
        return sessionIsEmpty(await res.json().catch(() => undefined))
      },
      () => {
        toast.error("로그인이 만료됐습니다")
        const back = `${window.location.pathname}${window.location.search}`
        window.setTimeout(() => window.location.assign(`${BASE_PATH}${loginPath(back)}`), MOVE_DELAY_MS)
      },
    )
    const watched: typeof window.fetch = async (input, init) => {
      const res = await original(input, init)
      if (res.status === 401) {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (shouldProbeSession(res.status, url, window.location.origin, BASE_PATH)) void gate()
      }
      return res
    }
    window.fetch = watched
    return () => {
      if (window.fetch === watched) window.fetch = original
    }
  }, [])
  return null
}
