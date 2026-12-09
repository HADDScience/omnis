// 입금 · 출금 — public.CrmPayment 에 기댄다. 장부(P10): 쓰기는 기존 도구(record_payment · settle_payments · delete_payment, confirm 확인)로만.
// 세금계산서 한 장에 나눠 들어온 돈이 여러 줄이 된다. 남은 돈은 저장하지 않는다 — list_receivables 가 계산한다.
// 공개 범위는 재직 구성원만(fixed [internal]). 장부라 자동 승인 · AI 제안을 켤 수 없다. 지우기는 질문 경로에 열리지 않는다.
import { defineType } from "../define"

export const paymentType = defineType({
  key: "payment",
  label: "입금 · 출금",
  labelPlural: "입금 · 출금",
  storage: "ledger",
  backing: "public.CrmPayment",
  llmDescription:
    "세금계산서에 들어온 돈(매출) · 나간 돈(매입) 한 줄 — 날짜 · 금액(원, 부가세 포함 실제 금액) · 어느 세금계산서 · 비고(입금자명 등). 받을 돈 목록은 list_receivables.",
  examples: [{ text: "이번 달 들어온 돈", note: "paid_on ≥ 이번 달 1일" }, { text: "이 세금계산서에 들어온 돈", note: "invoice = 세금계산서 id" }],
  visibilityPolicy: "fixed",
  visibilityFixed: ["internal"],
  fields: [
    { key: "note", label: "비고", dataType: "longtext", frame: "title", column: "note", filterable: true, llmDescription: "입금자명 · 「실제 입금일 모름」 등" },
    { key: "paid_on", label: "날짜", dataType: "date", frame: "startsOn", column: "paidOn", required: true, filterable: true, sortable: true },
    { key: "invoice", label: "세금계산서", dataType: "ref", refTypeKey: "tax_invoice", column: "invoiceId", required: true, filterable: true },
    { key: "amount", label: "금액", dataType: "money_krw", column: "amountKrw", required: true, filterable: true, sortable: true },
  ],
  actions: [
    { key: "record", label: "적기", kind: "create", tool: "record_payment", risk: "ledger" },
    { key: "settle", label: "시작 전 정리", kind: "custom", tool: "settle_payments", risk: "ledger" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_payment", risk: "destructive" },
  ],
})
