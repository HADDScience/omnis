"use client"

import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { apiUrl } from "@/lib/base-path"
import { archiveEntryKey, archiveItem, archiveKeysFor, lastFrom, mergeVisible, normalizeSlots, pinnedFrom, slotCount, type ArchiveKey } from "@/lib/archive-tabs"
import { useCurrentUser } from "@/components/layout/current-user"

/**
 * 아카이브 「고정한 탭」(lib/archive-tabs.ts) — 폰 막대와 PC 띠가 같이 쓰는 하나의 설정. 사람마다 저장한다.
 * 정본은 서버(User.workspaceLayout.archiveTabs, GET/PUT /api/workspace-layout)라 기기를 바꿔도 같다.
 * 첫 화면을 바로 그리려고 기기에도 사본을 둔다(없으면 기본 넷).
 *
 * - 폰 · PC 모두 서버 값을 읽는다. 처음 붙을 때와, 창으로 돌아올 때(다른 기기에서 바꿨을 수 있다) 다시 읽는다
 * - 같은 기기의 폰 막대 · PC 띠는 한 저장소를 본다 — 한쪽에서 바꾸면 다른 쪽이 바로 다시 그린다
 * - 서버에 값이 없는데 기기 사본이 있으면(저장이 실패했던 기기) 처음 한 번 서버로 옮긴다
 *
 * 마지막으로 본 하위 탭(workspaceLayout.archiveLast)도 같은 저장소에 둔다 — 아카이브에 들어갈 때 그 탭으로 간다(archiveEntryKey).
 */
const CACHE = "omnis.archiveTabs"
const CACHE_LAST = "omnis.archiveLast"
/** 창으로 돌아올 때 다시 읽는 최소 간격 */
const REFRESH_MS = 15_000

function readCache(): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(CACHE) ?? "null")
  } catch {
    return null
  }
}
function writeCache(pinned: ArchiveKey[]) {
  try {
    window.localStorage.setItem(CACHE, JSON.stringify(pinned))
  } catch {}
}

function readLastCache(): ArchiveKey | null {
  try {
    return lastFrom(window.localStorage.getItem(CACHE_LAST))
  } catch {
    return null
  }
}

// ─── 한 기기 안의 저장소 ───
let raw: unknown = undefined
let last: ArchiveKey | null = null
let started = false
let lastFetch = 0
let version = 0
const subs = new Set<() => void>()
const emit = () => {
  version++
  for (const f of subs) f()
}

async function readServer(): Promise<{ layout: Record<string, unknown> } | null> {
  const r = await fetch(apiUrl("/api/workspace-layout"), { cache: "no-store" })
  if (!r.ok) return null
  const d = (await r.json()) as { layout?: unknown }
  return { layout: d.layout && typeof d.layout === "object" && !Array.isArray(d.layout) ? (d.layout as Record<string, unknown>) : {} }
}

/**
 * 서버에 남긴다 — 다른 설정을 지우지 않게 읽어서 합친다. 쓰기는 하나씩 줄 세운다(고정한 탭 · 마지막 탭이 서로를 덮지 않게).
 * 고정한 탭은 사람이 정한 적이 있을 때만 쓴다(기본값을 저장값으로 굳히지 않는다)
 */
let queue: Promise<void> = Promise.resolve()
/**
 * 아직 서버에 닿지 않은 쓰기 수 — 칸마다 센다. 그동안 읽은 서버 값의 그 칸은 옛 값일 수 있어 덮어쓰지 않는다.
 * (칸을 나누지 않으면 앱을 열자마자 나가는 마지막 탭 쓰기 때문에 서버의 고정한 탭까지 버렸다)
 */
const pending = { archiveTabs: 0, archiveLast: 0 }
/** 칸마다 쓰기를 시작한 횟수 — 읽기가 도는 사이 새 쓰기가 시작됐으면 그 읽기의 그 칸은 옛 값이다 */
const writes = { archiveTabs: 0, archiveLast: 0 }
function writeServer(patch: { archiveTabs?: ArchiveKey[]; archiveLast?: ArchiveKey }) {
  const keys = (Object.keys(patch) as (keyof typeof pending)[]).filter((k) => k in pending)
  for (const k of keys) {
    pending[k]++
    writes[k]++
  }
  queue = queue.then(async () => {
    try {
      const cur = await readServer()
      await fetch(apiUrl("/api/workspace-layout"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout: { ...(cur?.layout ?? {}), ...patch } }),
      })
      lastFetch = Date.now()
    } catch {
    } finally {
      for (const k of keys) pending[k]--
    }
  })
  return queue
}

async function refresh(force = false) {
  if (!force && Date.now() - lastFetch < REFRESH_MS) return
  lastFetch = Date.now()
  try {
    const before = { ...writes }
    const cur = await readServer()
    if (!cur) return
    const stale = (k: keyof typeof writes) => pending[k] > 0 || writes[k] !== before[k]
    const saved = cur.layout.archiveTabs
    let changed = false
    if (stale("archiveTabs")) {
      // 내가 막 바꾼 값이 아직 가는 중이다 — 서버의 옛 값으로 되돌리지 않는다
    } else if (Array.isArray(saved)) {
      const next = pinnedFrom(saved)
      writeCache(next)
      if (JSON.stringify(next) !== JSON.stringify(pinnedFrom(raw))) {
        raw = next
        changed = true
      }
    } else {
      // 서버에 없고 기기 사본만 있다 — 처음 한 번 서버로 옮긴다
      const cached = readCache()
      if (Array.isArray(cached)) await writeServer({ archiveTabs: pinnedFrom(cached) })
    }
    const serverLast = lastFrom(cur.layout.archiveLast)
    if (stale("archiveLast")) {
      // 같은 까닭
    } else if (serverLast && serverLast !== last) {
      last = serverLast
      writeLastCache(serverLast)
      changed = true
    } else if (!serverLast && last) {
      await writeServer({ archiveLast: last })
    }
    if (changed) emit()
  } catch {}
}

function start() {
  if (started) return
  started = true
  const cached = readCache()
  last = readLastCache()
  if (Array.isArray(cached)) raw = cached
  emit()
  void refresh(true)
  const back = () => document.visibilityState === "visible" && void refresh()
  window.addEventListener("focus", back)
  document.addEventListener("visibilitychange", back)
  // 같은 브라우저의 다른 창에서 바꿨다
  window.addEventListener("storage", (e) => {
    if (e.key !== CACHE) return
    raw = readCache()
    emit()
  })
}

function writeLastCache(k: ArchiveKey) {
  try {
    window.localStorage.setItem(CACHE_LAST, k)
  } catch {}
}

/** 고정한 탭 저장 — 바로 그리고, 기기 사본과 서버에 남긴다 */
export async function savePinned(next: ArchiveKey[]) {
  raw = next
  writeCache(next)
  emit()
  await writeServer({ archiveTabs: next })
}

/** 마지막으로 본 하위 탭 — 바뀌었을 때만 남긴다 */
export function noteArchiveVisit(k: ArchiveKey) {
  if (k === last) return
  last = k
  writeLastCache(k)
  emit()
  void writeServer({ archiveLast: k })
}

const subscribe = (f: () => void) => {
  subs.add(f)
  return () => void subs.delete(f)
}

/** 고정한 탭 전체(순서대로) — PC 띠가 쓴다 */
export function usePinnedArchiveTabs(): { pinned: ArchiveKey[]; last: ArchiveKey | null; keys: ArchiveKey[]; save: (next: ArchiveKey[]) => Promise<void> } {
  // 이 사람이 볼 수 있는 탭 — 채용 담당이 아니면 지원서함은 저장값에 있어도 빠진다(lib/archive-tabs.ts archiveKeysFor)
  const { hrReviewer } = useCurrentUser()
  const keys = archiveKeysFor({ hrReviewer })
  // 서버 그리기 · 붙기 전에는 기본값(0) — 붙은 뒤 사본 · 서버 값으로 다시 그린다
  useSyncExternalStore(subscribe, () => version, () => 0)
  useEffect(() => start(), [])
  return { pinned: pinnedFrom(raw, keys), last: last && keys.includes(last) ? last : null, keys, save: savePinned }
}

/**
 * 아래 · 위 탭 줄의 「아카이브」 가 갈 곳 — 마지막으로 본 하위 탭(고정에 없으면 고정한 탭의 첫 칸, lib/archive-tabs.ts archiveEntryKey).
 * 아카이브 화면에 있는 동안은 지금 탭을 마지막 탭으로 남긴다. 폰 · PC 같은 규칙
 */
export function useArchiveEntry(active: ArchiveKey | null): string {
  const { pinned, last, keys } = usePinnedArchiveTabs()
  useEffect(() => {
    if (active) noteArchiveVisit(active)
  }, [active])
  return archiveItem(archiveEntryKey(active ?? last, pinned, keys)).href
}

/**
 * 폰 막대의 칸 — 고정한 탭의 앞에서부터 칸 수만큼. 칸을 바꾸면 보이는 칸만 바뀌고,
 * 칸 수 뒤에 고정해 둔 탭(PC 에서 더 고정한 것)은 지우지 않는다(lib/archive-tabs.ts mergeVisible).
 * enabled 는 옛 호출과 맞추려 받는다 — 서버 값은 폰 · PC 모두 읽는다
 */
export function useArchiveSlots(enabled: boolean) {
  void enabled
  // 서버 · 첫 화면은 넷(390px 폰 기준). 붙은 뒤 폭으로 다시 센다
  const [n, setN] = useState(4)
  useEffect(() => {
    const count = () => setN(slotCount(window.innerWidth))
    count()
    window.addEventListener("resize", count)
    return () => window.removeEventListener("resize", count)
  }, [])
  const { pinned, keys } = usePinnedArchiveTabs()
  const slots = normalizeSlots(pinned, n, keys)

  /** 칸 바꾸기 — 바로 그리고, 기기 사본과 서버에 남긴다 */
  const keysKey = keys.join(",")
  const save = useCallback(async (nextVisible: ArchiveKey[]) => savePinned(mergeVisible(pinnedFrom(raw, keysKey.split(",") as ArchiveKey[]), nextVisible)), [keysKey])

  return { slots, n, keys, save }
}
