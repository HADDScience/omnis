"use client"

import { useCallback, useEffect, useState } from "react"
import { apiUrl } from "@/lib/base-path"
import { normalizeSlots, slotCount, type ArchiveKey } from "@/lib/archive-tabs"

/**
 * 폰 아카이브 막대에 둘 하위 탭(lib/archive-tabs.ts) — 사람마다 저장한다.
 * 정본은 서버(User.workspaceLayout.archiveTabs, GET/PUT /api/workspace-layout)라 기기를 바꿔도 같다.
 * 첫 화면을 바로 그리려고 기기에도 사본을 둔다(없으면 기본 칸). 폰에서 앱을 열면 서버 값을 한 번 읽어 맞춘다.
 */
const CACHE = "omnis.archiveTabs"

function readCache(): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(CACHE) ?? "null")
  } catch {
    return null
  }
}
function writeCache(slots: ArchiveKey[]) {
  try {
    window.localStorage.setItem(CACHE, JSON.stringify(slots))
  } catch {}
}

export function useArchiveSlots(enabled: boolean) {
  // 서버 · 첫 화면은 넷(390px 폰 기준). 붙은 뒤 폭으로 다시 센다
  const [n, setN] = useState(4)
  const [raw, setRaw] = useState<unknown>(null)
  useEffect(() => {
    const count = () => setN(slotCount(window.innerWidth))
    count()
    setRaw(readCache())
    window.addEventListener("resize", count)
    return () => window.removeEventListener("resize", count)
  }, [])

  // 서버 값은 폰에서 앱을 연 뒤 한 번 읽는다 — 아카이브에 들어간 순간 읽으면 기본 칸이 먼저 보였다가 바뀌었다(새 기기)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    // 첫 그리기에서는 폭 판정이 서버 값(폰)이라 PC 에서도 enabled 가 잠깐 참이다 — 여기서 실제 폭을 다시 본다
    if (!enabled || loaded || window.matchMedia("(min-width: 768px)").matches) return
    setLoaded(true)
    fetch(apiUrl("/api/workspace-layout"), { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ layout?: { archiveTabs?: unknown } | null }>) : null))
      .then((d) => {
        const saved = d?.layout && typeof d.layout === "object" ? d.layout.archiveTabs : undefined
        if (Array.isArray(saved)) {
          setRaw(saved)
          writeCache(normalizeSlots(saved, 6))
        }
      })
      .catch(() => {})
  }, [enabled, loaded])

  const slots = normalizeSlots(raw, n)

  /** 칸 바꾸기 — 바로 그리고, 기기 사본과 서버에 남긴다(서버는 다른 설정을 지우지 않게 읽어서 합친다) */
  const save = useCallback(async (next: ArchiveKey[]) => {
    setRaw(next)
    writeCache(next)
    try {
      const cur = await fetch(apiUrl("/api/workspace-layout"), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      const layout = cur?.layout && typeof cur.layout === "object" && !Array.isArray(cur.layout) ? cur.layout : {}
      await fetch(apiUrl("/api/workspace-layout"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout: { ...layout, archiveTabs: next } }),
      })
    } catch {}
  }, [])

  return { slots, n, save }
}
