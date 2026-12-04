// 옴니스가 먼저 묻는 것(lib/proactive) — 화면 카드와 같은 일을 하는 도구 둘. 데이터만 둔다.
// 실행은 lib/tools/plan-prompts.ts → lib/proactive/store.ts. 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { CONFIRM_PROP } from "./planned"

export const PROMPT_TOOLS = [
  {
    name: "list_prompts",
    description: [
      "옴니스가 나에게 먼저 물은 것(업무 완료 확인 등) — 옴니스 방의 카드와 같다.",
      "열린 것에는 고를 수 있는 답 키가 붙는다. 답은 answer_prompt 의 prompt 에 이 목록의 prompt= 값을 넣는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "answered", "all"], description: "기본 open(답을 기다리는 것)" },
        limit: { type: "integer", description: "기본 20, 최대 100" },
      },
    },
  },
  {
    name: "answer_prompt",
    description: [
      "옴니스가 물은 것에 답한다 — 카드의 버튼을 누른 것과 같다(완료로 표시하면 업무가 완료된다). 사용자가 답을 말했을 때만 부른다.",
      "answer 는 list_prompts 가 보여 준 그 물음의 답 키 중 하나다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "물음 ID(list_prompts 의 prompt=)" },
        answer: { type: "string", description: "답 키 — 예: confirm_done(완료로 표시) · later(아직이요)" },
        confirm: CONFIRM_PROP,
      },
      required: ["prompt", "answer"],
    },
  },
  {
    name: "set_prompt_prefs",
    description: [
      "옴니스가 먼저 묻는 것을 종류별로 켜고 끈다 — 마이 → 알림 설정 「옴니스가 먼저 묻는 것」 스위치와 같다. 사용자가 말했을 때만 부른다.",
      "끄면 그 종류는 더 묻지 않고, 쌓여 있던 것도 보내지 않는다. 지금 켜짐은 list_prompts 끝 줄에 있다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["confirm_done"], description: "종류 — confirm_done 업무 완료 확인" },
        on: { type: "boolean" },
        confirm: CONFIRM_PROP,
      },
      required: ["kind", "on"],
    },
  },
] as const

export const PROMPT_READ_NAMES = ["list_prompts"] as const
