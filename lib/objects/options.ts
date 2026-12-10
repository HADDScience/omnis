// 선택지 묶음 — 기존 Postgres enum · text 값을 소문자 키에 대어 둔다(계획 §2-1).
// 옴니스 코어 입출력은 key, 기존 도구에 넘길 때만 legacyValue. 이름표는 화면이 쓰는 이름표와 같아야 한다 — 시험이 대조한다.
import { defineOptionSet } from "./define"

/** CompanyRecord.kind(enum RecordKind) — 이름표: lib/schemas/company.ts RECORD_KIND_LABEL */
export const recordKind = defineOptionSet({
  key: "record_kind",
  label: "연혁 종류",
  options: [
    { key: "grant", label: "지원사업", legacyValue: "GRANT" },
    { key: "award", label: "수상", legacyValue: "AWARD" },
    { key: "exhibition", label: "학회·전시", legacyValue: "EXHIBITION" },
    { key: "forum", label: "포럼·세미나", legacyValue: "FORUM" },
    { key: "education", label: "교육", legacyValue: "EDUCATION" },
    { key: "networking", label: "네트워킹", legacyValue: "NETWORKING" },
    { key: "internal", label: "내부행사", legacyValue: "INTERNAL" },
    { key: "milestone", label: "주요", legacyValue: "MILESTONE" },
  ],
})

/** CompanyRecord.visibility(enum RecordVisibility) — 공개 범위 토큰: public ↔ [], internal ↔ ["internal"] */
export const recordVisibility = defineOptionSet({
  key: "record_visibility",
  label: "공개범위",
  options: [
    { key: "public", label: "외부 공개 가능", legacyValue: "PUBLIC" },
    { key: "internal", label: "내부용 · 대외비", legacyValue: "INTERNAL" },
  ],
})

/** GrantDecision.stage(text + CHECK GrantDecision_stage_check) — 이름표 · 순서: lib/grants-labels.ts GRANT_STAGE_LABEL */
export const grantStage = defineOptionSet({
  key: "grant_stage",
  label: "국가과제 상태",
  options: [
    { key: "preparing", label: "준비", legacyValue: "PREPARING" },
    { key: "submitted", label: "제출 완료", legacyValue: "SUBMITTED" },
    { key: "selected", label: "선정됨", legacyValue: "SELECTED" },
    { key: "rejected", label: "미선정", legacyValue: "REJECTED" },
    { key: "in_progress", label: "수행 중", legacyValue: "IN_PROGRESS" },
    { key: "completed", label: "완료", legacyValue: "COMPLETED" },
    { key: "stopped", label: "중단", legacyValue: "STOPPED" },
  ],
})

/** CrmOrg.type(enum CrmOrgType) — 이름표: lib/crm.ts ORG_TYPE_LABEL */
export const orgTypeOptions = defineOptionSet({
  key: "org_type",
  label: "기관 종류",
  options: [
    { key: "university", label: "대학", legacyValue: "UNIVERSITY" },
    { key: "research", label: "연구원", legacyValue: "RESEARCH" },
    { key: "company", label: "기업", legacyValue: "COMPANY" },
    { key: "hospital", label: "병원", legacyValue: "HOSPITAL" },
    { key: "other", label: "기타", legacyValue: "OTHER" },
  ],
})

/** CrmQuote.status(enum CrmQuoteStatus) — 이름표: lib/crm.ts QUOTE_STATUS_LABEL */
export const quoteStatus = defineOptionSet({
  key: "quote_status",
  label: "견적 상태",
  options: [
    { key: "draft", label: "작성중", legacyValue: "DRAFT" },
    { key: "sent", label: "발송", legacyValue: "SENT" },
    { key: "done", label: "완료", legacyValue: "DONE" },
    { key: "cancelled", label: "취소", legacyValue: "CANCELLED" },
  ],
})

/** CrmShipment.kind(enum CrmShipmentKind) — 이름표: lib/crm.ts SHIPMENT_KIND_LABEL */
export const shipmentKind = defineOptionSet({
  key: "shipment_kind",
  label: "출고 종류",
  options: [
    { key: "sale", label: "판매", legacyValue: "SALE" },
    { key: "sample", label: "샘플", legacyValue: "SAMPLE" },
    { key: "gift", label: "증정", legacyValue: "GIFT" },
  ],
})

/** CrmShipment.status(enum CrmShipmentStatus) — 이름표: lib/crm.ts SHIPMENT_STATUS_LABEL */
export const shipmentStatus = defineOptionSet({
  key: "shipment_status",
  label: "출고 상태",
  options: [
    { key: "preparing", label: "준비중", legacyValue: "PREPARING" },
    { key: "shipping", label: "배송중", legacyValue: "SHIPPING" },
    { key: "delivered", label: "배송완료", legacyValue: "DELIVERED" },
  ],
})

/** CrmSampleRequest.status(enum CrmSampleStatus) — 이름표: lib/crm.ts SAMPLE_STATUS_LABEL */
export const sampleStatus = defineOptionSet({
  key: "sample_status",
  label: "샘플 상태",
  options: [
    { key: "pending", label: "미발송", legacyValue: "PENDING" },
    { key: "sent", label: "발송완료", legacyValue: "SENT" },
  ],
})

/** MeetingNote.kind(text + CHECK) — 이름표: lib/schemas/meeting-note.ts MEETING_KIND_LABEL. 값이 소문자라 key 와 legacyValue 가 같다 */
export const meetingKind = defineOptionSet({
  key: "meeting_kind",
  label: "회의록 종류",
  options: [
    { key: "internal", label: "내부 회의", legacyValue: "internal" },
    { key: "external_meeting", label: "외부 미팅", legacyValue: "external_meeting" },
    { key: "event", label: "행사 · 교육 · 세미나", legacyValue: "event" },
    { key: "consult", label: "상담 · 방문", legacyValue: "consult" },
  ],
})

/** CrmStockMove.direction(enum CrmStockDirection) — 재고 장부의 방향. 현재고 = Σ 입고 − Σ 출고 */
export const stockDirection = defineOptionSet({
  key: "stock_direction",
  label: "재고 방향",
  options: [
    { key: "in", label: "입고", legacyValue: "IN" },
    { key: "out", label: "출고", legacyValue: "OUT" },
  ],
})

/** TaxInvoice.direction(enum TaxInvoiceDirection) — 매출(받을 돈) · 매입(줄 돈) */
export const taxInvoiceDirection = defineOptionSet({
  key: "tax_invoice_direction",
  label: "세금계산서 방향",
  options: [
    { key: "sale", label: "매출", legacyValue: "SALE" },
    { key: "purchase", label: "매입", legacyValue: "PURCHASE" },
  ],
})

/** ip.progress_entries.next_turn(text, CHECK us · firm · none) — 지금 누구 차례인지 */
export const ipNextTurn = defineOptionSet({
  key: "ip_next_turn",
  label: "차례",
  options: [
    { key: "us", label: "우리", legacyValue: "us" },
    { key: "firm", label: "사무소", legacyValue: "firm" },
    { key: "none", label: "없음", legacyValue: "none" },
  ],
})

/** ip.progress_entries.entity_kind(text, CHECK trademark · patent) */
export const ipEntityKind = defineOptionSet({
  key: "ip_entity_kind",
  label: "지식재산권 종류",
  options: [
    { key: "trademark", label: "상표", legacyValue: "trademark" },
    { key: "patent", label: "특허", legacyValue: "patent" },
  ],
})

/** MeetingNote.pressPlan(text + CHECK) — 홈페이지 기사(뉴스)로 낼지. 이름표: lib/schemas/meeting-note.ts MEETING_PRESS_LABEL */
export const meetingPressPlan = defineOptionSet({
  key: "meeting_press_plan",
  label: "기사화 여부",
  options: [
    { key: "planned", label: "기사화", legacyValue: "planned" },
    { key: "none", label: "안 함", legacyValue: "none" },
    { key: "undecided", label: "미정", legacyValue: "undecided" },
  ],
})

export const OPTION_SETS = [recordKind, recordVisibility, grantStage, orgTypeOptions, quoteStatus, shipmentKind, shipmentStatus, sampleStatus, meetingKind, meetingPressPlan, stockDirection, taxInvoiceDirection, ipNextTurn, ipEntityKind] as const
