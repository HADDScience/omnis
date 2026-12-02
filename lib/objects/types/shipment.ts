// 출고 — public.CrmShipment 에 기댄다. 쓰기는 기존 CRM 도구(record_shipment · update_shipment · delete_shipment, confirm 확인)로만.
// P9(2순위 유형). 출고가 남긴 재고 이동(CrmStockMove)은 장부 유형 stock_move(P10)다 — 여기 칸이 아니다.
import { defineType } from "../define"

export const shipmentType = defineType({
  key: "shipment",
  label: "출고",
  labelPlural: "출고",
  storage: "table",
  backing: "public.CrmShipment",
  llmDescription:
    "제품을 기관에 내보낸 한 건 — 출고번호(SH001 꼴) · 출고일 · 종류(판매 · 샘플 · 증정) · 기관 · 제품 · 개수(젤은 ml) · 상태(준비중 · 배송중 · 배송완료) · 어느 견적 · 샘플 요청에서 나왔는지.",
  examples: [{ text: "이번 주 배송중인 출고", note: "status = shipping" }, { text: "샘플로 나간 출고", note: "kind = sample" }],
  visibilityPolicy: "inherit",
  fields: [
    { key: "code", label: "출고번호", dataType: "text", frame: "title", column: "code", required: true, readOnly: true, filterable: true, llmDescription: "SH001 꼴. 만들 때 정해진다" },
    { key: "shipped_at", label: "출고일", dataType: "date", frame: "startsOn", column: "shippedAt", required: true, filterable: true, sortable: true },
    { key: "kind", label: "종류", dataType: "option", optionSetKey: "shipment_kind", column: "kind", filterable: true },
    { key: "org", label: "기관", dataType: "ref", refTypeKey: "org", frame: "org", column: "orgId", required: true, filterable: true },
    { key: "product", label: "제품", dataType: "ref", refTypeKey: "product", column: "productId", required: true, filterable: true },
    { key: "quantity", label: "개수", dataType: "number", column: "quantity", llmDescription: "젤 타입 출고는 비고 volume_ml 이 출고 ml" },
    { key: "status", label: "상태", dataType: "option", optionSetKey: "shipment_status", column: "status", filterable: true },
    { key: "quote", label: "견적", dataType: "ref", refTypeKey: "quote", column: "quoteId", filterable: true },
    { key: "sample", label: "샘플 요청", dataType: "ref", refTypeKey: "sample", column: "sampleRequestId", filterable: true },
    { key: "concentration_pct", label: "농도(%)", dataType: "number", column: "concentrationPct", llmDescription: "젤 타입 제품만" },
    { key: "volume_ml", label: "출고 ml", dataType: "number", column: "volumeMl", llmDescription: "젤 타입 제품만, 총량" },
    { key: "note", label: "메모", dataType: "longtext", column: "note" },
  ],
  actions: [
    { key: "create", label: "남기기", kind: "create", tool: "record_shipment", risk: "write" },
    { key: "update", label: "고치기", kind: "update", tool: "update_shipment", risk: "write" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_shipment", risk: "destructive" },
  ],
})
