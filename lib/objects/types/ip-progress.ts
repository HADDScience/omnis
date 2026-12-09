// 지식재산권 진행 기록 — ip.progress_entries 에 기댄다(Prisma 밖 표, 읽기는 lib/objects/store.ts 의 SQL 길).
// 장부(P10, 사건 장부): 추가하고 정정한다. 상태 · 번호는 이 줄에서 파생된다(ip.apply_progress_entry 트리거가 대장을 고친다).
// 쓰기는 기존 도구(add_progress · ip_progress_edit)로만 — 지식재산권 구성원만, add_progress 는 read_guide 확인 코드(guide)를 받는다.
// 공개 범위는 지식재산권 구성원만(fixed [group:ip]) — 비구성원은 describe_type 에서도 이 유형을 보지 않는다.
// 장부라 자동 승인 · AI 제안을 켤 수 없다. 지우기는 destructive 라 질문 경로에 열리지 않는다.
import { defineType } from "../define"

export const ipProgressType = defineType({
  key: "ip_progress",
  label: "지식재산권 진행 기록",
  labelPlural: "지식재산권 진행 기록",
  storage: "ledger",
  backing: "ip.progress_entries",
  llmDescription:
    "상표 · 특허 한 건에 일어난 일 한 줄 — 날짜 · 대상(TM-13 · PT-07 꼴) · 사건(출원 · 의견제출통지 · 등록 …) · 옮긴 상태 · 메일 방향 · 상대 · 차례(우리 · 사무소 · 없음) · 기한 · 출원/등록번호 · 메모. 대장의 상태 · 번호는 이 줄들에서 나온다.",
  examples: [{ text: "우리가 답해야 하는 진행 기록", note: "next_turn = us" }, { text: "TM-13 진행 기록", note: "entity_id = TM-13" }],
  visibilityPolicy: "fixed",
  visibilityFixed: ["group:ip"],
  fields: [
    { key: "event", label: "사건", dataType: "text", frame: "title", column: "stage", filterable: true, llmDescription: "무슨 일이 있었나 — list_stages 의 사건 이름" },
    { key: "occurred_on", label: "날짜", dataType: "date", frame: "startsOn", column: "occurred_on", required: true, filterable: true, sortable: true },
    { key: "entity_kind", label: "종류", dataType: "option", optionSetKey: "ip_entity_kind", column: "entity_kind", required: true, filterable: true },
    { key: "entity_id", label: "대상", dataType: "text", column: "entity_id", required: true, filterable: true, llmDescription: "TM-13 · PT-07 꼴. 모르면 list_ip 로 찾는다" },
    { key: "status", label: "상태", dataType: "text", column: "status", filterable: true, llmDescription: "이 기록이 옮긴 상태(출원전 · 출원 · 등록 · 거절 · 포기). 비면 사건이 정한다" },
    { key: "direction", label: "메일 방향", dataType: "text", column: "direction", filterable: true, llmDescription: "수신 · 송신. 메일이 아니면 비어 있다" },
    { key: "counterpart", label: "상대", dataType: "text", column: "counterpart", filterable: true },
    { key: "next_turn", label: "차례", dataType: "option", optionSetKey: "ip_next_turn", column: "next_turn", filterable: true },
    { key: "due_on", label: "기한", dataType: "date", frame: "endsOn", column: "due_on", filterable: true, sortable: true },
    { key: "app_no", label: "출원번호", dataType: "text", column: "app_no", filterable: true },
    { key: "reg_no", label: "등록번호", dataType: "text", column: "reg_no", filterable: true },
    { key: "probability", label: "등록 가능성(%)", dataType: "number", column: "probability" },
    { key: "note", label: "메모", dataType: "longtext", column: "note" },
    { key: "source", label: "출처", dataType: "text", column: "source", readOnly: true, filterable: true, llmDescription: "manual · mail · excel · edit" },
  ],
  actions: [
    { key: "add", label: "남기기", kind: "create", tool: "add_progress", risk: "ledger" },
    { key: "turn", label: "차례 · 기한 바꾸기", kind: "update", tool: "ip_progress_edit", risk: "ledger" },
    { key: "delete", label: "지우기", kind: "delete", tool: "ip_progress_edit", risk: "destructive" },
  ],
})
