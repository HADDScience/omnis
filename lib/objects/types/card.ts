// 지식 카드 — public.OmnisCard 에 기댄다. 쓰기는 기존 도구(write_omnis_card · delete_omnis_card)로만.
// P7 에서 등록한다: 옛 카드 제안(CardProposal)을 Proposal 로 옮기려면 유형 행이 있어야 한다(Proposal.typeKey 외래키).
// 본문(content Json)은 칸으로 두지 않는다 — 카드 본문은 get_omnis_card 가 읽고, 검색은 OMNIS_CARD 조각이 맡는다.
import { defineType } from "../define"

export const cardType = defineType({
  key: "card",
  label: "지식 카드",
  labelPlural: "지식 카드",
  storage: "table",
  backing: "public.OmnisCard",
  llmDescription:
    "회사에 오래 남을 지식 한 장 — 제품 · 규칙 · 절차 · 결정. 업무가 끝나면 AI 가 그 대화에서 고칠 것을 제안한다. 본문은 get_omnis_card 로 읽는다.",
  examples: [{ text: "제품·기술 분류의 지식 카드 목록" }, { text: "AI 가 최근 고친 카드", note: "sort -ai_updated_at" }],
  // 카드는 재직 구성원 모두가 본다(외부 자료에는 쓰지 않는다)
  visibilityPolicy: "fixed",
  visibilityFixed: ["internal"],
  aiPropose: true,
  // lib/card-proposals.ts 의 옛 기준(최근 50건 중 20건 이상 · 80%)과 같은 값. env(CARD_AUTO_*)가 있으면 그 값이 이긴다
  autoApply: { groupBy: [], minDecided: 20, minRate: 0.8, streak: 0, window: 50 },
  // 제안에만 있는 칸 — 카드 본문 전체(통째로 다시 쓴다, 증분이 아니다)와 카드에 더할 근거 목록(OmnisCard.sourceRefs)
  proposalFields: [
    { key: "content", label: "본문", dataType: "json", column: "content" },
    { key: "source_refs", label: "근거 목록", dataType: "json", column: "sourceRefs" },
  ],
  fields: [
    { key: "title", label: "제목", dataType: "text", frame: "title", column: "title", required: true, filterable: true },
    { key: "category", label: "분류", dataType: "ref", refTypeKey: "card_category", column: "categoryId", required: true, filterable: true },
    { key: "version", label: "판", dataType: "number", column: "version", readOnly: true },
    { key: "ai_updated_at", label: "AI 가 고친 때", dataType: "datetime", column: "aiUpdatedAt", readOnly: true, sortable: true },
    { key: "updated_by", label: "고친 사람", dataType: "person", column: "updatedById", readOnly: true },
  ],
  actions: [
    { key: "save", label: "쓰기 · 고치기", kind: "upsert", tool: "write_omnis_card", risk: "write" },
    { key: "delete", label: "지우기", kind: "delete", tool: "delete_omnis_card", risk: "destructive" },
  ],
})
