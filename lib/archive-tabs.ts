// 아카이브 하위 탭 — 한 곳. PC 는 제목줄 아래 띠(components/layout/archive-nav.tsx)에 그 사람이 볼 수 있는 탭을 다 두고,
// 폰은 아래 떠 있는 막대가 아카이브로 들어가면 하위 탭 막대로 모양을 바꾼다(components/layout/archive-tab-bar.tsx).
// 폰 막대에는 칸이 모자라 사람마다 둘 탭을 고른다 — 그 규칙은 여기 순수 함수로. 시험: lib/archive-tabs.test.ts
//
// 「고정한 탭」(작업지시자 결정 2026-12-02): 폰 막대에서 고른 탭과 그 순서는 하나의 설정이다. 폰 · PC 가 같이 쓴다.
//   저장값(User.workspaceLayout.archiveTabs)은 고정한 탭 전체 · 순서 — 폰 칸 수보다 많을 수 있다.
//   폰 막대는 앞에서부터 칸 수만큼(normalizeSlots), PC 띠는 볼 수 있는 탭 모두 — 고정한 탭을 같은 순서로 앞에, 나머지는 옅게 뒤에(pcTabs).

export type ArchiveKey = "cards" | "grants" | "certs" | "nas" | "ip" | "crm" | "meetings" | "applications"

export interface ArchiveItem {
  key: ArchiveKey
  href: string
  label: string
  isActive: (pathname: string) => boolean
  /** 채용 담당만 보는 탭(lib/hr/reviewers.ts) — 담당이 아니면 띠 · 막대 · 시트 어디에도 없다(있다는 것도 보이지 않는다) */
  reviewerOnly?: true
}

export const ARCHIVE_ITEMS: readonly ArchiveItem[] = [
  {
    key: "cards",
    href: "/omnis",
    label: "회사 정보",
    isActive: (p) =>
      (p === "/omnis" || p.startsWith("/omnis/")) &&
      !p.startsWith("/omnis/nas") &&
      !p.startsWith("/omnis/grants") &&
      !p.startsWith("/omnis/certs") &&
      !p.startsWith("/omnis/meetings") &&
      !p.startsWith("/omnis/applications"),
  },
  { key: "grants", href: "/omnis/grants", label: "국가과제", isActive: (p) => p.startsWith("/omnis/grants") },
  { key: "certs", href: "/omnis/certs", label: "인증", isActive: (p) => p.startsWith("/omnis/certs") },
  { key: "nas", href: "/omnis/nas", label: "시놀로지", isActive: (p) => p.startsWith("/omnis/nas") },
  { key: "ip", href: "/ip", label: "지식재산권", isActive: (p) => p === "/ip" || p.startsWith("/ip/") },
  { key: "crm", href: "/crm/quotes", label: "고객·견적", isActive: (p) => p.startsWith("/crm") },
  // 뒤에 붙인다 — 저장한 적 없는 사람의 폰 막대 기본 칸(앞에서부터)이 바뀌지 않게
  { key: "meetings", href: "/omnis/meetings", label: "회의록", isActive: (p) => p.startsWith("/omnis/meetings") },
  // 채용 지원서함 — 마이에서 옮겨 왔다(2026-12-28). 채용 담당에게만
  { key: "applications", href: "/omnis/applications", label: "지원서함", isActive: (p) => p.startsWith("/omnis/applications"), reviewerOnly: true },
]

const KEYS = ARCHIVE_ITEMS.map((i) => i.key)
export const archiveItem = (key: ArchiveKey) => ARCHIVE_ITEMS.find((i) => i.key === key)!

/**
 * 이 사람이 볼 수 있는 하위 탭(목록 순서). 아래 함수들은 keys 를 받으면 그 안에서만 고른다 —
 * 채용 담당이 아니면 지원서함이 저장값에 남아 있어도(담당에서 빠짐) 띠 · 막대 · 시트에 나오지 않는다
 */
export function archiveKeysFor({ hrReviewer }: { hrReviewer: boolean }): ArchiveKey[] {
  return ARCHIVE_ITEMS.filter((i) => !i.reviewerOnly || hrReviewer).map((i) => i.key)
}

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
export function normalizeSlots(saved: unknown, n: number, keys: readonly ArchiveKey[] = KEYS): ArchiveKey[] {
  const out: ArchiveKey[] = []
  if (Array.isArray(saved)) for (const k of saved) if ((keys as unknown[]).includes(k) && !out.includes(k as ArchiveKey)) out.push(k as ArchiveKey)
  for (const k of keys) if (out.length < n && !out.includes(k)) out.push(k)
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
export const sheetChoices = (shown: readonly ArchiveKey[], keys: readonly ArchiveKey[] = KEYS): ArchiveKey[] => keys.filter((k) => !shown.includes(k))

/**
 * 시트에서 고른 탭으로 칸 바꾸기 — 지금 탭이 있던 칸이 고른 탭으로 바뀐다(다른 칸은 그대로). 이미 있는 탭을 고르면 그대로.
 * 지금 탭이 칸에 없으면(주소로 바로 들어와 displaySlots 가 마지막 칸에 잠시 보인 탭) 칸 구성을 바꾸지 않는다 —
 * 그 화면은 임시로 보일 뿐이고, 사람이 고른 구성을 덮어쓰지 않는다(2026-12-02 운영 버그). 고른 탭으로 옮겨 가기만 한다
 */
export function replaceSlot(slots: readonly ArchiveKey[], active: ArchiveKey | null, pick: ArchiveKey): ArchiveKey[] {
  if (slots.includes(pick)) return [...slots]
  const i = active ? slots.indexOf(active) : -1
  if (i < 0) return [...slots]
  return slots.map((k, j) => (j === i ? pick : k))
}

// ─── 고정한 탭(폰 · PC 공유) ────────────────────────────────────────

/** 저장한 적이 없을 때 고정한 탭 — 폰 막대 기본 칸과 같다(390px 폰 넷) */
export const DEFAULT_PINNED_COUNT = 4

/** 저장값 → 고정한 탭(모르는 키 · 겹친 키를 버린다, 채우지 않는다). 저장한 적이 없으면(배열이 아님) 기본 넷 */
export function pinnedFrom(saved: unknown, keys: readonly ArchiveKey[] = KEYS): ArchiveKey[] {
  if (!Array.isArray(saved)) return defaultSlots(DEFAULT_PINNED_COUNT)
  const out: ArchiveKey[] = []
  for (const k of saved) if ((keys as unknown[]).includes(k) && !out.includes(k as ArchiveKey)) out.push(k as ArchiveKey)
  return out
}

/**
 * 폰 막대에서 칸을 바꿨다 — 보이는 칸(앞 n 개)만 바뀌고, 칸 수 뒤에 고정해 둔 탭(PC 에서 더 고정한 것)은 지우지 않는다.
 * 새로 보이게 된 탭이 뒤에 고정돼 있었으면 뒤에서는 뺀다
 */
export function mergeVisible(pinned: readonly ArchiveKey[], visible: readonly ArchiveKey[]): ArchiveKey[] {
  const tail = pinned.slice(visible.length).filter((k) => !visible.includes(k))
  return [...visible, ...tail]
}

/** PC 띠 — 볼 수 있는 탭 모두(keys). 고정한 탭을 같은 순서로 앞에, 나머지는 목록 순서로 뒤에(옅게) */
export function pcTabs(pinned: readonly ArchiveKey[], keys: readonly ArchiveKey[] = KEYS): { key: ArchiveKey; pinned: boolean }[] {
  const mine = pinned.filter((k) => keys.includes(k))
  return [...mine.map((key) => ({ key, pinned: true })), ...keys.filter((k) => !mine.includes(k)).map((key) => ({ key, pinned: false }))]
}

/** 고정 · 고정 해제 — 고정하면 고정한 탭 맨 뒤에 붙는다 */
export function togglePin(pinned: readonly ArchiveKey[], key: ArchiveKey): ArchiveKey[] {
  return pinned.includes(key) ? pinned.filter((k) => k !== key) : [...pinned, key]
}

/** 고정한 탭의 순서 바꾸기 — key 를 to 자리로(끌어 놓기) */
export function movePinned(pinned: readonly ArchiveKey[], key: ArchiveKey, to: number): ArchiveKey[] {
  if (!pinned.includes(key)) return [...pinned]
  const rest = pinned.filter((k) => k !== key)
  const at = Math.max(0, Math.min(to, rest.length))
  return [...rest.slice(0, at), key, ...rest.slice(at)]
}

// ─── 아카이브에 들어갈 때(폰 · PC 같은 규칙) ─────────────────────────

/** 저장값 → 마지막으로 본 하위 탭(모르면 null) */
export const lastFrom = (saved: unknown): ArchiveKey | null => ((KEYS as unknown[]).includes(saved) ? (saved as ArchiveKey) : null)

/**
 * 아카이브 탭을 누르면 갈 하위 탭 — 마지막으로 본 탭. 그것이 고정한 탭에 없거나 기록이 없으면 고정한 탭의 첫 칸.
 * 지식 카드를 기본값으로 쓰지 않는다(예전에는 /omnis 로 고정돼 있어 들어갈 때마다 지식 카드가 열렸다).
 * 고정한 탭이 하나도 없으면 폰 막대가 채우는 첫 칸(목록 첫째)
 */
export function archiveEntryKey(last: ArchiveKey | null, pinned: readonly ArchiveKey[], keys: readonly ArchiveKey[] = KEYS): ArchiveKey {
  if (last && pinned.includes(last) && keys.includes(last)) return last
  return normalizeSlots(pinned, 1, keys)[0]
}
