// 견적 — public.CrmQuote 에 기댄다. 쓰기는 기존 CRM 도구(create_quote · update_quote · delete_quote, confirm 확인)로만.
// P9(2순위 유형). 품목(CrmQuoteItem)은 칸이 아니라 하위 표다 — 금액 합계 · 부가세는 저장하지 않고 읽을 때 계산한다(결정 기록 2026-11-26).
import { defineType } from "../define"

export const quoteType = defineType({
  key: "quote",
  label: "견적",
  labelPlural: "견적",
  storage: "table",
  backing: "public.CrmQuote",
  llmDescription:
    "기관에 보낸 견적서 한 건 — 견적번호(HADD240924-001 꼴) · 견적일 · 기관 · 담당 연락처 · 상태(작성중 · 발송 · 완료 · 취소). 품목 · 금액 합계는 list_quotes 가 계산해 보인다.",
  examples: [{ text: "이번 달 발송한 견적 목록", note: "status = sent, quoted_at ≥ 이번 달 1일" }, { text: "○○대학교에 보낸 견적" }],
  visibilityPolicy: "inherit",
  fields: [
    { key: "code", label: "견적번호", dataType: "text", frame: "title", column: "code", required: true, readOnly: true, filterable: true, llmDescription: "HADD240924-001 꼴. 만들 때 정해진다" },
    { key: "quoted_at", label: "견적일", dataType: "date", frame: "startsOn", column: "quotedAt", required: true, filterable: true, sortable: true },
    { key: "org", label: "기관", dataType: "ref", refTypeKey: "org", frame: "org", column: "orgId", required: true, filterable: true },
    { key: "contact", label: "담당 연락처", dataType: "ref", refTypeKey: "contact", column: "contactId", filterable: true },
    { key: "status", label: "상태", dataType: "option", optionSetKey: "quote_status", column: "status", filterable: true },
    { key: "discount", label: "할인액", dataType: "number", column: "discountAmount", llmDescription: "실제로 깎인 금액(원)" },
    { key: "vat_rate", label: "부가세율(%)", dataType: "number", column: "vatRate" },
    { key: "tax_invoiced_at", label: "세금계산서 발행", dataType: "datetime", column: "taxInvoicedAt", filterable: true, sortable: true },
    { key: "note", label: "메모", dataType: "longtext", column: "note" },
  ],
  actions: [
    { key: "create", label: "만들기", kind: "create", tool: "create_quote", risk: "write" },
    { key: "update", label: "고치기", kind: "update", tool: "update_quote", risk: "write" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_quote", risk: "destructive" },
  ],
})
