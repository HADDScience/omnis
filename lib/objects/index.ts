// 옴니스 코어 유형 레지스트리 — 등록한 유형과 선택지 묶음. 데이터만 둔다.
// 앱(화면 · 도구)은 아직 쓰지 않는다. 쓰는 곳은 scripts/objects-sync.ts(P2, DB 정의 표로 옮긴다)뿐이고,
// P5 의 일반 읽기 도구(describe_type · list_objects · get_object)가 앱에서 처음 쓴다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md
import type { OptionSetDef, TypeDef } from "./define"
import { OPTION_SETS } from "./options"
import { cardType } from "./types/card"
import { contactType } from "./types/contact"
import { grantDecisionType } from "./types/grant-decision"
import { ipProgressType } from "./types/ip-progress"
import { orgType } from "./types/org"
import { paymentType } from "./types/payment"
import { quoteType } from "./types/quote"
import { recordType } from "./types/record"
import { sampleType } from "./types/sample"
import { meetingType } from "./types/meeting"
import { shipmentType } from "./types/shipment"
import { stockMoveType } from "./types/stock-move"
import { taxInvoiceType } from "./types/tax-invoice"

export const OBJECT_TYPES: readonly TypeDef[] = [recordType, grantDecisionType, orgType, cardType, quoteType, shipmentType, sampleType, contactType, meetingType, stockMoveType, taxInvoiceType, paymentType, ipProgressType]

/**
 * 등록 예정 유형(계획 §4 의 2순위 · 장부) — ref · 연결이 미리 가리킬 수 있게 키와 기대는 테이블만 둔다.
 * 등록하면 여기서 빼고 OBJECT_TYPES 에 넣는다(시험이 겹침을 막는다).
 */
export const PLANNED_TYPES: Readonly<Record<string, string>> = {
  task: "public.Task",
  project: "public.Project",
  card_category: "public.OmnisCategory",
  product: "public.CrmProduct",
  certification: "public.CompanyCertification",
  grant_notice: "public.GrantNotice",
  member: "public.User",
  trademark: "ip.trademarks",
  patent: "ip.patents",
}

export const OPTION_SET_MAP: ReadonlyMap<string, OptionSetDef> = new Map(OPTION_SETS.map((s) => [s.key, s]))

export const getObjectType = (key: string) => OBJECT_TYPES.find((t) => t.key === key)

/** 유형 키 → 기대는 테이블(등록 + 등록 예정) */
export function backingOf(typeKey: string): string | null {
  return getObjectType(typeKey)?.backing ?? PLANNED_TYPES[typeKey] ?? null
}

/** 옴니스 코어 선택지 키 → 기존 값(기존 도구에 넘길 때) */
export function toLegacyOption(setKey: string, key: string): string | undefined {
  return OPTION_SET_MAP.get(setKey)?.options.find((o) => o.key === key)?.legacyValue
}

/** 기존 값 → 옴니스 코어 선택지 키 */
export function fromLegacyOption(setKey: string, legacy: string): string | undefined {
  return OPTION_SET_MAP.get(setKey)?.options.find((o) => o.legacyValue === legacy)?.key
}
