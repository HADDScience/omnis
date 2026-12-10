// 회사 정보 탭(/omnis) — 옴니스 코어에 등록된 모든 유형을 유형 정의의 칸 그대로 보는 기본 화면.
// 주소 ↔ 읽기 입력(list_objects 와 같은 filters · sort · cursor)을 바꾸는 순수 함수만 둔다. 권한은 lib/objects/read.ts(browse*)가 본다.
// 시험: lib/company-info.test.ts
//
// 주소 꼴: /omnis?type=record&sort=-starts_on&cursor=20&f:kind:eq=award&f:starts_on:gte=2025-01-01
//   f:<칸 키>:<연산> = 값 — 연산은 list_objects 의 것(eq · ne · in · contains · gte · lte · is_empty)

import type { BrowseField } from "@/lib/objects/read"

export const BASE = "/omnis"

/** 유형 정의에서 거를 때 화면이 쓰는 연산 — 칸 자료형마다 */
export function filterOpsFor(f: Pick<BrowseField, "dataType">): ("eq" | "contains" | "gte" | "lte")[] {
  switch (f.dataType) {
    case "option":
    case "multi_option":
    case "bool":
      return ["eq"]
    case "date":
    case "datetime":
    case "number":
    case "money_krw":
      return ["gte", "lte"]
    default:
      return ["contains"]
  }
}

export interface BrowseQuery {
  type: string | null
  filters: { field: string; op: string; value: string }[]
  sort: string | null
  cursor: number
}

type Params = Record<string, string | string[] | undefined>

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

/** 주소 → 읽기 입력. 빈 값은 버린다. 칸 · 연산이 맞는지는 읽기 층이 본다(틀리면 오류 글) */
export function parseBrowseQuery(sp: Params): BrowseQuery {
  const type = one(sp.type)?.trim() || null
  const sort = one(sp.sort)?.trim() || null
  const cursor = Math.max(0, Math.floor(Number(one(sp.cursor)) || 0))
  const filters: BrowseQuery["filters"] = []
  for (const [k, raw] of Object.entries(sp)) {
    const m = /^f:([a-z][a-z0-9_]*):(eq|ne|in|contains|gte|lte|is_empty)$/.exec(k)
    const value = one(raw)?.trim()
    if (!m || !value) continue
    filters.push({ field: m[1], op: m[2], value })
  }
  filters.sort((a, b) => (a.field + a.op).localeCompare(b.field + b.op))
  return { type, filters, sort, cursor }
}

/** 읽기 입력 → 주소. 바꿀 것만 덮어 쓴다(바꾸면 쪽은 처음으로) */
export function browseHref(q: BrowseQuery, patch: Partial<BrowseQuery> = {}): string {
  const next = { ...q, ...patch, cursor: patch.cursor ?? (Object.keys(patch).length ? 0 : q.cursor) }
  const p = new URLSearchParams()
  if (next.type) p.set("type", next.type)
  for (const f of next.filters) p.set(`f:${f.field}:${f.op}`, f.value)
  if (next.sort) p.set("sort", next.sort)
  if (next.cursor) p.set("cursor", String(next.cursor))
  const s = p.toString()
  return s ? `${BASE}?${s}` : BASE
}

/** 열 머리를 누르면 — 지금 그 칸 오름차순이면 내림차순, 아니면 오름차순 */
export function sortToggle(current: string | null, key: string): string {
  return current === key ? `-${key}` : key
}

export const detailHref = (type: string, id: string) => `${BASE}/types/${encodeURIComponent(type)}/${encodeURIComponent(id)}`

/**
 * 회의록 전용 화면 — omnis-hotfix 가 따로 만든다(2026-12-10). 그 화면의 주소가 정해지면 이 값만 바꾼다.
 * 회의록 유형은 이 탭에서 목록을 그리지 않고 그 화면으로만 잇는다
 */
export const MEETING_SCREEN = "/omnis/meetings"

/**
 * 유형마다 따로 있는 맞춤 화면(설계서 원칙 — 그 코드는 고치지 않고 잇기만 한다). 한 건 주소가 있으면 id 를 넣는다
 */
export function customScreen(type: string, id?: string): string | null {
  switch (type) {
    case "card":
      return id ? `/omnis/${encodeURIComponent(id)}` : null
    case "quote":
      return id ? `/crm/quotes/${encodeURIComponent(id)}` : "/crm/quotes"
    case "org":
      return id ? `/crm/orgs/${encodeURIComponent(id)}` : "/crm/orgs"
    case "sample":
      return "/crm/samples"
    case "tax_invoice":
    case "payment":
      return "/crm/invoices"
    case "stock_move":
    case "shipment":
      return "/crm/inventory"
    case "record":
      return "/omnis/records"
    case "grant_decision":
      return "/omnis/grants"
    case "ip_progress":
      return "/ip"
    case "meeting":
      return MEETING_SCREEN
    default:
      return null
  }
}

/** 유형을 고르지 않았을 때 — 지식 카드(예전 이 탭의 첫 화면). 못 보면 볼 수 있는 첫 유형 */
export function defaultType(visible: readonly string[]): string | null {
  if (visible.includes("card")) return "card"
  return visible.find((k) => k !== "meeting") ?? null
}
