// 설문 대상 — Global Config(lib/flags.ts 「AI 활용 설문 대상」) → 환경변수 AI_SURVEY_ALLOW_USER_IDS → 아무도 없음. 30초 캐시.
import { flagEnv } from "@/lib/flags"
import { surveyAllowed } from "./access"

export async function surveyAllowedNow(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  return surveyAllowed(userId, await flagEnv())
}
