// 오늘 아침 시트 — 화면이 쓰는 이름. 모양의 정본은 백엔드 lib/today/types.ts(계약 ~/work/omnis-reports/today-sheet/api.md)다.
// 여기서는 그것을 다시 내보내고 화면에만 필요한 이름을 더한다(타입만 — 서버 모듈을 들이지 않는다)
export type {
  Person,
  TodaySheet,
  TodayTask,
  TodayItem,
  ReviewPiece,
  ReviewMessage,
  ReviewCard,
  ConversationPage,
  Fact as ReviewFact,
  Candidate as ReviewCandidate,
} from "@/lib/today/types"
export type { ItemKind } from "@/lib/today/rules"

export type Deck = "brief" | "review"

export type ReviewPick = { taskId: string } | { newTask: string } | "none" | "unsure"
