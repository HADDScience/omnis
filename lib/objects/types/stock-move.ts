// 재고 이동 — public.CrmStockMove 에 기댄다. 장부(P10): 쓰기는 기존 CRM 도구(record_stock · delete_stock_move, confirm 확인)로만.
// 현재고는 저장하지 않는다 — Σ 입고 − Σ 출고로 구한다(list_products). 출고 · 생산에서 파생된 줄은 그 기록을 지워야 사라진다.
// 공개 범위는 재직 구성원만(fixed [internal]) — 재고 수량은 외부 자료 생성 경로에 내보내지 않는다.
// 장부라 자동 승인 · AI 제안을 켤 수 없다(define.ts 가 막는다). 지우기는 destructive 라 질문 경로에 열리지 않는다.
import { defineType } from "../define"

export const stockMoveType = defineType({
  key: "stock_move",
  label: "재고 이동",
  labelPlural: "재고 이동",
  storage: "ledger",
  backing: "public.CrmStockMove",
  llmDescription:
    "재고 장부 한 줄 — 날짜 · 제품 · 방향(입고 · 출고) · 수량(제품 단위, 젤은 ml) · 농도(젤) · 사유. 출고(shipment)에서 나온 줄은 그 출고를 가리킨다. 현재고는 이 줄들의 합이다 — list_products 로 본다.",
  examples: [{ text: "이번 달 원료 입고 기록", note: "direction = in, moved_at ≥ 이번 달 1일" }, { text: "애드젤 폐기 기록", note: "direction = out, note contains 폐기" }],
  visibilityPolicy: "fixed",
  visibilityFixed: ["internal"],
  fields: [
    { key: "note", label: "사유", dataType: "longtext", frame: "title", column: "note", filterable: true, llmDescription: "원료 입고 · 폐기 · 실사 등" },
    { key: "moved_at", label: "날짜", dataType: "date", frame: "startsOn", column: "movedAt", required: true, filterable: true, sortable: true },
    { key: "product", label: "제품", dataType: "ref", refTypeKey: "product", column: "productId", required: true, filterable: true },
    { key: "direction", label: "방향", dataType: "option", optionSetKey: "stock_direction", column: "direction", required: true, filterable: true },
    { key: "quantity", label: "수량", dataType: "number", column: "quantity", required: true, sortable: true, llmDescription: "제품 단위(개 · g). 젤 타입은 ml" },
    { key: "concentration_pct", label: "농도(%)", dataType: "number", column: "concentrationPct", filterable: true, llmDescription: "젤 타입만 — 어느 농도 칸의 재고인가" },
    { key: "shipment", label: "출고", dataType: "ref", refTypeKey: "shipment", column: "shipmentId", readOnly: true, filterable: true, llmDescription: "출고에서 파생된 줄이면 그 출고. 사람이 직접 적은 줄은 비어 있다" },
  ],
  actions: [
    { key: "record", label: "적기", kind: "create", tool: "record_stock", risk: "ledger" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_stock_move", risk: "destructive" },
  ],
})
