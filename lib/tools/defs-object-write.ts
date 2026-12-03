// 옴니스 코어 일반 쓰기 도구(P10) — propose_object 는 제안만, run_action 은 기존 도구를 부른다. 데이터만 둔다.
// 실행: lib/tools/plan-object-write.ts → lib/objects/propose.ts · lib/objects/action-map.ts. 계획 §7-2
// 입력은 Gemini 에도 그대로 가게 [{ field, value }] 목록 · 문자열 value 만 쓴다(빈 object 를 받지 않는다).
import { CONFIRM_PROP } from "./planned"

const TYPE = { type: "string", description: "유형 키(예: record · org · quote). describe_type 으로 고른다" } as const
const pairs = (description: string) =>
  ({
    type: "array",
    description,
    items: {
      type: "object",
      properties: {
        field: { type: "string", description: "칸 키" },
        value: { type: "string", description: "늘 문자열. 날짜 YYYY-MM-DD · 고르기는 선택지 키 · 목록은 JSON" },
      },
      required: ["field", "value"],
    },
  }) as const

export const OBJECT_WRITE_TOOLS = [
  {
    name: "propose_object",
    description: [
      "옴니스 코어 제안을 올린다 — 바로 쓰지 않는다. 사람이 AI 제안 화면 · decide_proposal 에서 채택해야 반영된다.",
      "근거 채팅 글의 구절을 글자 그대로(quote) 준다. 서버가 원문에서 찾고, 하나라도 없으면 만들지 않는다.",
      "지금은 새로 만들기만: record(title · kind · grade · starts_on · organizer · period_raw · confidential) · card(title · category 분류 이름 · content 본문).",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        type: TYPE,
        op: { type: "string", enum: ["create"], description: "create 새로 만들기" },
        fields: pairs("제안할 칸과 값"),
        reason: { type: "string", description: "왜 제안하나 — 한 줄" },
        evidence: {
          type: "array",
          description: "근거 1~5개",
          items: {
            type: "object",
            properties: {
              sourceKind: { type: "string", enum: ["chat_message"] },
              sourceId: { type: "string", description: "글 ID(list_chat 의 「글 …」)" },
              quote: { type: "string", description: "그 글에서 글자 그대로 옮긴 구절(6자 이상)" },
            },
            required: ["sourceKind", "sourceId", "quote"],
          },
        },
        confirm: CONFIRM_PROP,
      },
      required: ["type", "op", "fields", "evidence"],
    },
  },
  {
    name: "run_action",
    description: [
      "옴니스 코어 유형의 동작을 실행한다 — 그 동작이 감싼 기존 쓰기 도구를 같은 권한 · 확인으로 부른다. confirm 이 없으면 미리보기만.",
      "이름을 아는 전용 쓰기 도구(record_sample · create_quote · save_company_record 등)가 있으면 그것을 먼저 쓴다.",
      "동작과 입력 칸은 describe_type 의 「동작」. 고치기 · 지우기는 input 에 id(list_objects 줄의 [ ] 안 값)를 넣는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        type: TYPE,
        action: { type: "string", description: "동작 키(예: save · create · update · delete)" },
        input: pairs("id 와 바꿀 칸"),
        confirm: CONFIRM_PROP,
      },
      required: ["type", "action"],
    },
  },
] as const
