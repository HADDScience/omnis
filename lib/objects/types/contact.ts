// 연락처(담당자) — public.CrmContact 에 기댄다. 쓰기는 기존 CRM 도구(create_contact, confirm 확인)로만. 고치기 · 지우기 도구는 아직 없다.
// P9(2순위 유형). 바깥 기관에 있는 사람이라 공개 범위는 재직 구성원만(fixed [internal]) — 외부 자료 생성 경로는 이름도 보지 않는다.
// 전화 · 이메일은 칸으로 두지 않는다 — 개인 연락처가 옴니스 코어 색인 · 값 이력에 들어가지 않게. 연락처 값은 기존 CRM 화면 · find_org 로 본다.
import { defineType } from "../define"

export const contactType = defineType({
  key: "contact",
  label: "연락처",
  labelPlural: "연락처",
  storage: "table",
  backing: "public.CrmContact",
  llmDescription:
    "바깥 기관의 담당자 한 사람 — 이름 · 직함(교수 · 소장 · 박사 …) · 소속 기관 · 연락처 코드(CT001 꼴) · 메모. 견적 · 샘플 요청의 「담당 연락처」 가 이것을 가리킨다. 전화 · 이메일은 여기 없다 — find_org 로 본다.",
  examples: [{ text: "○○대학교 담당자 목록", note: "org = 기관 id(find_org)" }, { text: "교수님 연락처 목록", note: "job_title contains 교수" }],
  visibilityPolicy: "fixed",
  visibilityFixed: ["internal"],
  fields: [
    { key: "name", label: "이름", dataType: "text", frame: "title", column: "name", required: true, filterable: true },
    { key: "code", label: "연락처 코드", dataType: "text", column: "code", readOnly: true, filterable: true, llmDescription: "CT001 꼴. 만들 때 정해진다" },
    { key: "org", label: "기관", dataType: "ref", refTypeKey: "org", frame: "org", column: "orgId", required: true, filterable: true },
    { key: "job_title", label: "직함", dataType: "text", column: "title", filterable: true, llmDescription: "교수 · 소장 · 박사 등" },
    { key: "note", label: "메모", dataType: "longtext", column: "note" },
  ],
  actions: [{ key: "create", label: "더하기", kind: "create", tool: "create_contact", risk: "write" }],
})
