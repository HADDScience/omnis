"use client"

import { useEffect } from "react"

import { apiUrl } from "@/lib/base-path"
import { PRESENCE_PING_MS } from "@/lib/notify-rules"
import { currentSubscription, refreshSubscription } from "@/lib/pwa"

/** 사람이 이 화면을 만졌다는 신호 — use-visible-interval 과 같은 묶음 */
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const

/** 「쓰는 중」 = 창이 보이고(visible) 포커스돼 있다. 뒤에 깔린 탭 · 다른 앱 뒤의 창은 쓰는 중이 아니다 */
const inUse = () => document.visibilityState === "visible" && document.hasFocus()

/**
 * 「이 기기에서 쓰는 중」 을 서버에 알린다. 화면에 아무것도 그리지 않는다.
 * 서버는 쓰는 중인 기기 하나로만 푸시를 보내고, 없으면 우선순위 첫 기기로 보낸다(lib/push-routing.ts).
 *
 * 타이머가 아니라 사람의 동작에 맞춰 보낸다. 만지지 않으면 요청이 없어 Neon 이 잠들 수 있다.
 * 창이 가려지거나 화면이 잠기면(visibilitychange → hidden · pagehide) 곧바로 「쓰는 중 아님」 을 보낸다 —
 * 3분(ACTIVE_WINDOW_MS)을 기다리지 않고 휴대폰이 받게.
 */
export function PushPresence() {
  useEffect(() => {
    let last = 0
    let endpoint: string | null | undefined

    const endpointOf = async () => {
      if (endpoint === undefined) endpoint = (await currentSubscription().catch(() => null))?.endpoint ?? null
      return endpoint
    }

    const ping = () => {
      if (!inUse()) return
      const now = Date.now()
      if (now - last < PRESENCE_PING_MS) return
      last = now
      void (async () => {
        await fetch(apiUrl("/api/push/presence"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: await endpointOf(), active: true }),
        }).catch(() => {})
      })()
    }

    const leave = () => {
      last = 0
      // 페이지가 닫히는 중에도 가도록 sendBeacon. endpoint 를 아직 모르면(첫 신호 전) 보낼 것이 없다
      if (endpoint === undefined) return
      const body = JSON.stringify({ endpoint, active: false })
      if (!navigator.sendBeacon?.(apiUrl("/api/push/presence"), new Blob([body], { type: "application/json" }))) {
        void fetch(apiUrl("/api/push/presence"), { method: "POST", body, keepalive: true, headers: { "Content-Type": "application/json" } }).catch(() => {})
      }
    }

    const onVisibility = () => (document.visibilityState === "visible" ? ping() : leave())

    // 이 기기의 종류 · 이름을 맞춘다(iPad 판별 · 백필 뒤 보정) — 화면을 열 때 한 번
    void endpointOf().then((ep) => (ep ? refreshSubscription() : undefined))
    ping()
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("pagehide", leave)
    window.addEventListener("focus", ping)
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, ping, { passive: true })
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("pagehide", leave)
      window.removeEventListener("focus", ping)
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, ping)
    }
  }, [])

  return null
}
