// 설문 대상 — Global Config(lib/flags.ts 「AI 활용 설문 대상」) → 환경변수 AI_SURVEY_ALLOW_USER_IDS → 아무도 없음. 30초 캐시.
import { flagEnv } from "@/lib/flags"
import { surveyAllowed, surveyEntryOn } from "./access"

export async function surveyAllowedNow(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  return surveyAllowed(userId, await flagEnv())
}

/** 화면 입구(마이 카드 · 안내 띠 · 사용 안내 장면)를 보일지 — 입구 스위치가 켜져 있고 설문 대상일 때만 */
export async function surveyEntryShownFor(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  const env = await flagEnv()
  return surveyEntryOn(env) && surveyAllowed(userId, env)
}

/** 입구 스위치만 — 관리자 › 운영의 설문 칸 */
export async function surveyEntryOnNow(): Promise<boolean> {
  return surveyEntryOn(await flagEnv())
}
