// AI 활용 설문을 누가 볼 수 있나 — 시범 기간에는 허용한 계정만(작업지시자 2026-11-11).
// 순수(prisma 없음). 시험: lib/ai-survey/access.test.ts
//
//   AI_SURVEY_ALLOW_USER_IDS   쉼표(또는 공백)로 나눈 User.id 목록. "*" 는 전원.
// 값이 없으면 아무에게도 열지 않는다 — 설정을 빠뜨린 배포가 전원에게 여는 일이 없게.
// 누구인지(이름 · id)는 코드와 저장소에 두지 않는다. 스위치 저장값(/admin/flags, Global Config)이 있으면 그것이 먼저고
// 재배포 없이 바뀐다 — 서버는 lib/ai-survey/access-server.ts 의 surveyAllowedNow 로 읽는다. 환경변수는 설정이 없을 때만.
// 허용 밖 사용자에게는 진입 줄을 그리지 않고, 화면과 API 는 404 다(있는지도 알리지 않는다).

export const SURVEY_ALLOW_ENV = "AI_SURVEY_ALLOW_USER_IDS"

/**
 * 화면 입구 스위치(lib/flags-rules.ts AI_SURVEY_ENTRY) — 설문을 쓰지 않는 동안 입구만 숨긴다(2026-12-28).
 * 켜져 있어야 「on」. 값이 없으면 숨긴다. 대상(surveyAllowed)과 따로 본다 — 주소로 들어오면 대상인 사람에게는 그대로 열린다
 */
export const SURVEY_ENTRY_FLAG = "AI_SURVEY_ENTRY"
export const surveyEntryOn = (env: Record<string, string | undefined>): boolean => env[SURVEY_ENTRY_FLAG] === "on"

/** env 는 flagEnv() 로 받는다(access-server.ts) — process.env 를 직접 보면 Global Config 대상이 먹지 않는다 */
export function surveyAllowList(env: Record<string, string | undefined>): { all: boolean; ids: Set<string> } {
  const parts = (env[SURVEY_ALLOW_ENV] ?? "").split(/[\s,]+/).filter(Boolean)
  return { all: parts.includes("*"), ids: new Set(parts.filter((p) => p !== "*")) }
}

export function surveyAllowed(userId: string | null | undefined, env: Record<string, string | undefined>): boolean {
  if (!userId) return false
  const list = surveyAllowList(env)
  return list.all || list.ids.has(userId)
}
