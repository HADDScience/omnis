// 세금계산서 — public.TaxInvoice 에 기댄다. 장부(P10): 쓰기는 기존 도구(import_tax_invoice · link_tax_invoice · delete_tax_invoice, confirm 확인)로만.
// 금액은 정수 원(BigInt). 매출 잠정치는 이 표의 공급가액 합이다 — 확정(결산서) · 계획과 섞어 더하지 않는다.
// 품목(TaxInvoiceItem)은 칸이 아니라 하위 표다. 검산 결과(checks, Json)는 칸으로 두지 않는다.
// 공개 범위는 재직 구성원만(fixed [internal]). 장부라 자동 승인 · AI 제안을 켤 수 없다. 지우기는 질문 경로에 열리지 않는다.
import { defineType } from "../define"

export const taxInvoiceType = defineType({
  key: "tax_invoice",
  label: "세금계산서",
  labelPlural: "세금계산서",
  storage: "ledger",
  backing: "public.TaxInvoice",
  llmDescription:
    "홈택스 전자세금계산서 한 장 — 승인번호 · 매출/매입 · 발행일 · 공급자 · 공급받는자 · 공급가액 · 세액 · 합계(원) · 이어진 기관 · 견적. 받은 돈 · 남은 돈은 list_receivables 가 계산한다.",
  examples: [{ text: "올해 매출 세금계산서", note: "direction = sale, issued_on ≥ 올해 1월 1일" }, { text: "견적에 안 이어진 매출 세금계산서", note: "direction = sale, quote is_empty" }],
  visibilityPolicy: "fixed",
  visibilityFixed: ["internal"],
  fields: [
    { key: "approval_no", label: "승인번호", dataType: "text", frame: "title", column: "approvalNo", required: true, readOnly: true, filterable: true },
    { key: "direction", label: "매출/매입", dataType: "option", optionSetKey: "tax_invoice_direction", column: "direction", required: true, readOnly: true, filterable: true },
    { key: "kind", label: "종류", dataType: "text", column: "kind", readOnly: true, filterable: true, llmDescription: "일반 · 수정" },
    { key: "original_approval_no", label: "당초 승인번호", dataType: "text", column: "originalApprovalNo", readOnly: true, filterable: true, llmDescription: "수정세금계산서일 때 고친 원래 장" },
    { key: "issued_on", label: "발행일", dataType: "date", frame: "startsOn", column: "issuedOn", required: true, readOnly: true, filterable: true, sortable: true },
    { key: "supplier_name", label: "공급자", dataType: "text", column: "supplierName", required: true, readOnly: true, filterable: true },
    { key: "supplier_biz_no", label: "공급자 사업자번호", dataType: "text", column: "supplierBizNo", required: true, readOnly: true, filterable: true },
    { key: "buyer_name", label: "공급받는자", dataType: "text", column: "buyerName", required: true, readOnly: true, filterable: true },
    { key: "buyer_biz_no", label: "공급받는자 사업자번호", dataType: "text", column: "buyerBizNo", required: true, readOnly: true, filterable: true },
    { key: "supply", label: "공급가액", dataType: "money_krw", column: "supplyKrw", required: true, readOnly: true, filterable: true, sortable: true },
    { key: "tax", label: "세액", dataType: "money_krw", column: "taxKrw", required: true, readOnly: true },
    { key: "total", label: "합계", dataType: "money_krw", column: "totalKrw", required: true, readOnly: true, filterable: true, sortable: true },
    { key: "org", label: "기관", dataType: "ref", refTypeKey: "org", frame: "org", column: "orgId", filterable: true },
    { key: "quote", label: "견적", dataType: "ref", refTypeKey: "quote", column: "quoteId", filterable: true },
    { key: "file_name", label: "원본 파일", dataType: "text", column: "fileName", readOnly: true },
    { key: "read_by", label: "읽은 방법", dataType: "text", column: "readBy", required: true, readOnly: true, llmDescription: "text(PDF 글자) · vision(AI 판독, 사람이 확인) · excel(홈택스 목록)" },
  ],
  actions: [
    { key: "import", label: "올리기", kind: "create", tool: "import_tax_invoice", risk: "ledger" },
    { key: "link", label: "견적에 잇기", kind: "update", tool: "link_tax_invoice", risk: "ledger" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_tax_invoice", risk: "destructive" },
  ],
})
