"use client"

import { useEffect, useRef, useState } from "react"
import { usePathname } from "next/navigation"
import { BASE_PATH } from "@/lib/base-path"
import { forgetDirect, recordArrival, taskBackHref, taskDetailId, type TaskOrigins } from "@/lib/task-back"

const ORIGINS_KEY = "omnis:task-origins"
/** ← 를 눌러 가는 곳 — 그곳이 업무 상세면 도착을 「다시 온 것」 으로 본다 */
const BACK_KEY = "omnis:task-back-to"
const CHANGED = "omnis:task-origins"

function storage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function readOrigins(): TaskOrigins {
  try {
    const v = JSON.parse(storage()?.getItem(ORIGINS_KEY) ?? "{}")
    return v && typeof v === "object" ? v : {}
  } catch {
    return {}
  }
}

const strip = (p: string) => (BASE_PATH && p.startsWith(BASE_PATH) ? p.slice(BASE_PATH.length) || "/" : p)
const here = () => strip(window.location.pathname) + window.location.search + window.location.hash

/**
 * 업무 상세에 어디서 들어왔는지 적는다 — 셸(FloatingNav)에서 한 번만 부른다.
 * 누르는 순간의 주소를 잡는다 — 채팅 글 안이면 그 글 자리(#m-<id>)까지. 앱을 새로 열어 업무에 바로 들어오면 옛 기록을 지운다.
 */
export function useTaskOriginTracker() {
  const pathname = usePathname()
  const last = useRef<string | null>(null)
  const clicked = useRef<{ to: string | null; from: string } | null>(null)
  const popped = useRef(false)

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null
      const msg = target?.closest("[data-message-id]")?.getAttribute("data-message-id")
      const from = msg ? `${strip(window.location.pathname)}${window.location.search}#m-${msg}` : here()
      const a = target?.closest<HTMLAnchorElement>("a[href]")
      if (!a) {
        // 줄 · 카드를 눌러 router.push 하는 화면 — 누른 때의 주소를 잡아 둔다
        clicked.current = { to: null, from }
        return
      }
      const url = new URL(a.href, window.location.href)
      if (url.origin !== window.location.origin) return
      const to = strip(url.pathname)
      clicked.current = taskDetailId(to) ? { to, from } : null
    }
    const onPop = () => {
      popped.current = true
    }
    document.addEventListener("click", onClick, true)
    window.addEventListener("popstate", onPop)
    return () => {
      document.removeEventListener("click", onClick, true)
      window.removeEventListener("popstate", onPop)
    }
  }, [])

  useEffect(() => {
    const store = storage()
    const before = readOrigins()
    let next = before
    if (last.current === null) {
      // 문서를 새로 열었다 — 새로고침 · 뒤로 가기 복원이 아니면 바로 들어온 것이다(알림 · 링크 · 홈 화면 앱 다시 열기)
      const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined
      if (nav?.type !== "reload" && nav?.type !== "back_forward") next = forgetDirect(before, pathname)
    } else {
      const backTo = store?.getItem(BACK_KEY) ?? null
      if (backTo) store?.removeItem(BACK_KEY)
      next = recordArrival(before, {
        to: pathname,
        from: last.current,
        clicked: clicked.current,
        revisit: popped.current || backTo === pathname,
      })
    }
    if (next !== before) {
      try {
        store?.setItem(ORIGINS_KEY, JSON.stringify(next))
      } catch {}
    }
    clicked.current = null
    popped.current = false
    last.current = here()
    window.dispatchEvent(new Event(CHANGED))
  }, [pathname])
}

/** 업무 상세의 ← 가 갈 곳(lib/task-back.ts). 첫 화면은 그 업무의 방이고, 기록을 읽으면 바뀐다 */
export function useTaskBackHref(taskId: string | null): string {
  const [from, setFrom] = useState<string | null>(null)
  useEffect(() => {
    const sync = () => setFrom(taskId ? readOrigins()[`/tasks/${taskId}`] ?? null : null)
    sync()
    window.addEventListener(CHANGED, sync)
    return () => window.removeEventListener(CHANGED, sync)
  }, [taskId])
  return taskBackHref(taskId, from)
}

/** ← 를 누를 때 — 가는 곳이 업무 상세면 그 업무의 들어온 곳을 덮지 않게 */
export function markTaskBack(href: string) {
  try {
    storage()?.setItem(BACK_KEY, href.split(/[?#]/)[0])
  } catch {}
}
