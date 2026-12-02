// 아카이브 하위 탭 — 한 곳. PC 는 제목줄 아래 띠(components/layout/archive-nav.tsx)에 여섯 개를 다 두고,
// 폰은 아래 떠 있는 막대가 아카이브로 들어가면 하위 탭 막대로 모양을 바꾼다(components/layout/archive-tab-bar.tsx).
// 폰 막대에는 칸이 모자라 사람마다 둘 탭을 고른다 — 그 규칙은 여기 순수 함수로. 시험: lib/archive-tabs.test.ts

export type ArchiveKey = "cards" | "grants" | "certs" | "nas" | "ip" | "crm"

export interface ArchiveItem {
  key: ArchiveKey
  href: string
  label: string
  isActive: (pathname: string) => boolean
}

export const ARCHIVE_ITEMS: readonly ArchiveItem[] = [
  {
    key: "cards",
    href: "/omnis",
    label: "지식 카드",
    isActive: (p) =>
      (p === "/omnis" || p.startsWith("/omnis/")) &&
      !p.startsWith("/omnis/nas") &&
      !p.startsWith("/omnis/grants") &&
      !p.startsWith("/omnis/certs"),
  },
  { key: "grants", href: "/omnis/grants", label: "국가과제", isActive: (p) => p.startsWith("/omnis/grants") },
  { key: "certs", href: "/omnis/certs", label: "인증", isActive: (p) => p.startsWith("/omnis/certs") },
  { key: "nas", href: "/omnis/nas", label: "시놀로지", isActive: (p) => p.startsWith("/omnis/nas") },
  { key: "ip", href: "/ip", label: "지식재산권", isActive: (p) => p === "/ip" || p.startsWith("/ip/") },
  { key: "crm", href: "/crm/quotes", label: "고객·견적", isActive: (p) => p.startsWith("/crm") },
]

const KEYS = ARCHIVE_ITEMS.map((i) => i.key)
export const archiveItem = (key: ArchiveKey) => ARCHIVE_ITEMS.find((i) => i.key === key)!

/** 지금 화면의 하위 탭. 아카이브 밖이면 null */
export function activeArchiveKey(pathname: string): ArchiveKey | null {
  return ARCHIVE_ITEMS.find((i) => i.isActive(pathname))?.key ?? null
}

/** 폰 막대의 칸 수 — ← 원(46px)과 캡슐 테두리를 빼고 칸마다 72px 남짓. 좁은 폰(320px 대)은 셋 */
export function slotCount(viewportWidth: number): number {
  return viewportWidth < 360 ? 3 : 4
}

/** 저장한 적이 없을 때 — 목록 앞에서부터 */
export const defaultSlots = (n: number): ArchiveKey[] => KEYS.slice(0, n)

/**
 * 저장값 다듬기 — 모르는 키 · 겹친 키를 버리고, 모자라면 목록 순서대로 채우고, 넘치면 자른다.
 * 저장값이 깨져도(옛 판 · 손으로 고친 값) 늘 n 칸이 나온다
 */
export function normalizeSlots(saved: unknown, n: number): ArchiveKey[] {
  const out: ArchiveKey[] = []
  if (Array.isArray(saved)) for (const k of saved) if ((KEYS as unknown[]).includes(k) && !out.includes(k as ArchiveKey)) out.push(k as ArchiveKey)
  for (const k of KEYS) if (out.length < n && !out.includes(k)) out.push(k)
  return out.slice(0, n)
}

/**
 * 막대에 보일 칸 — 지금 화면의 탭이 고른 칸에 없으면(주소로 바로 들어옴 · PC 띠에서 옮김) 마지막 칸에 잠시 그 탭을 보인다.
 * 저장값은 바꾸지 않는다 — 지금 탭은 늘 막대에 보여야 해서다
 */
export function displaySlots(slots: readonly ArchiveKey[], active: ArchiveKey | null): ArchiveKey[] {
  if (!active || slots.includes(active) || !slots.length) return [...slots]
  return [...slots.slice(0, -1), active]
}

/** 시트에 나올 탭 — 지금 막대(보이는 칸)에 없는 것, 목록 순서 */
export const sheetChoices = (shown: readonly ArchiveKey[]): ArchiveKey[] => KEYS.filter((k) => !shown.includes(k))

/**
 * 시트에서 고른 탭으로 칸 바꾸기 — 지금 탭이 있던 칸이 고른 탭으로 바뀐다(다른 칸은 그대로).
 * 지금 탭이 칸에 없으면(displaySlots 가 잠시 보인 마지막 칸) 마지막 칸을 바꾼다. 이미 있는 탭을 고르면 그대로
 */
export function replaceSlot(slots: readonly ArchiveKey[], active: ArchiveKey | null, pick: ArchiveKey): ArchiveKey[] {
  if (slots.includes(pick)) return [...slots]
  const i = active ? slots.indexOf(active) : -1
  const at = i >= 0 ? i : slots.length - 1
  return slots.map((k, j) => (j === at ? pick : k))
}
