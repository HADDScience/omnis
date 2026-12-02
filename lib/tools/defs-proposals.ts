// 옴니스 코어 제안 도구(P7) — 유형이 무엇이든 같은 두 도구로 AI 제안을 보고 판단한다. 데이터만 둔다.
// 실행은 lib/tools/plan-proposals.ts → lib/objects/proposals.ts. 계획: mydocs/plans/2026-11-27-ontology-phase1.md §5-3
// 옛 이름(list_record_proposals · list_card_proposals · decide_record_proposal · decide_card_proposal)은 그대로 두고(결정 Q6 (c)),
// 같은 함수를 지나 같은 결과를 낸다.
import { CONFIRM_PROP } from "./planned"

const TYPE = { type: "string", enum: ["record", "card"], description: "유형 키 — record 연혁 · card 지식 카드. 비우면 모두" } as const

export const PROPOSAL_TOOLS = [
  {
    name: "list_proposals",
    description: [
      "AI 가 채팅 · 업무에서 찾아 올린 제안(연혁 후보 · 지식 카드 갱신)과 유형별 정확도 · 자동 반영 상태 — 화면 AI 제안과 같다.",
      "제안마다 근거 원문 인용이 붙는다. 판단은 decide_proposal 의 proposal 에 이 목록의 proposal= 값을 넣는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        type: TYPE,
        status: { type: "string", enum: ["pending", "decided", "all"], description: "기본 pending(확인 대기)" },
        limit: { type: "integer", description: "기본 40, 최대 100" },
      },
    },
  },
  {
    name: "decide_proposal",
    description: [
      "AI 제안을 채택(accept) · 거절(reject) · 되돌리기(revert: 채택 · 자동 반영으로 생긴 것을 원래대로) 한다 — 화면 AI 제안과 같다. 사용자가 판단을 말했을 때만 부른다.",
      "연혁 후보는 고칠 칸(title · occurred_on · kind · grade · confidential · organizer)을 주면 고쳐서 채택한다 — 정확도에서는 원안과 다름으로 센다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        proposal: { type: "string", description: "제안 ID(list_proposals 의 proposal=)" },
        action: { type: "string", enum: ["accept", "reject", "revert"] },
        title: { type: "string", description: "연혁만 — 고친 제목" },
        occurred_on: { type: "string", description: "연혁만 — YYYY-MM-DD" },
        kind: { type: "string", enum: ["grant", "award", "exhibition", "forum", "education", "networking", "internal", "milestone"], description: "연혁만 — 종류(describe_type record)" },
        grade: { type: "string", enum: ["major", "general"], description: "연혁만 — major 기업현황카드 후보 · general 상세 연혁" },
        confidential: { type: "boolean", description: "연혁만 — 대외비" },
        organizer: { type: "string", description: "연혁만 — 주관 기관" },
        confirm: CONFIRM_PROP,
      },
      required: ["proposal", "action"],
    },
  },
] as const

export const PROPOSAL_READ_NAMES = ["list_proposals"] as const
export type ProposalReadName = (typeof PROPOSAL_READ_NAMES)[number]
