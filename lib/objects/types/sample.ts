// 샘플 요청 — public.CrmSampleRequest 에 기댄다. 쓰기는 기존 CRM 도구(record_sample · update_sample · delete_sample, confirm 확인)로만.
// P9(2순위 유형). 딸린 샘플 출고(CrmShipment kind SAMPLE)는 shipment 유형이다 — 여기 칸이 아니다.
import { defineType } from "../define"

export const sampleType = defineType({
  key: "sample",
  label: "샘플 요청",
  labelPlural: "샘플 요청",
  storage: "table",
  backing: "public.CrmSampleRequest",
  llmDescription:
    "기관이 요청한 샘플 한 건 — 요청번호(HADD251202-001 꼴) · 요청일 · 기관 · 담당 연락처 · 제품 · 요청사항 원문 · 소개경로 · 상태(미발송 · 발송완료) · 보낸 날. 보낸 수량 · ml 는 딸린 출고(shipment)에 있다.",
  examples: [{ text: "아직 안 보낸 샘플 요청", note: "status = pending" }, { text: "학회에서 온 샘플 요청", note: "referral contains 학회" }],
  visibilityPolicy: "inherit",
  fields: [
    { key: "code", label: "요청번호", dataType: "text", frame: "title", column: "code", required: true, readOnly: true, filterable: true, llmDescription: "HADD251202-001 꼴. 만들 때 정해진다" },
    { key: "requested_at", label: "요청일", dataType: "date", frame: "startsOn", column: "requestedAt", required: true, filterable: true, sortable: true },
    { key: "org", label: "기관", dataType: "ref", refTypeKey: "org", frame: "org", column: "orgId", required: true, filterable: true },
    { key: "contact", label: "담당 연락처", dataType: "ref", refTypeKey: "contact", column: "contactId", filterable: true },
    { key: "product", label: "제품", dataType: "ref", refTypeKey: "product", column: "productId", filterable: true },
    { key: "request", label: "요청사항", dataType: "longtext", column: "request", filterable: true, llmDescription: "요청 원문" },
    { key: "referral", label: "소개경로", dataType: "text", column: "referral", filterable: true, llmDescription: "학회 · 지인 · QR · 전화" },
    { key: "status", label: "상태", dataType: "option", optionSetKey: "sample_status", column: "status", filterable: true },
    { key: "sent_at", label: "보낸 날", dataType: "datetime", column: "sentAt", filterable: true, sortable: true },
    { key: "concentration_pct", label: "농도(%)", dataType: "number", column: "concentrationPct", llmDescription: "젤 타입 제품만" },
    { key: "volume_ml", label: "보낼 ml", dataType: "number", column: "volumeMl", llmDescription: "젤 타입 제품만, 총량" },
    { key: "note", label: "메모", dataType: "longtext", column: "note" },
  ],
  actions: [
    { key: "create", label: "남기기", kind: "create", tool: "record_sample", risk: "write" },
    { key: "update", label: "고치기", kind: "update", tool: "update_sample", risk: "write" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_sample", risk: "destructive" },
  ],
})
