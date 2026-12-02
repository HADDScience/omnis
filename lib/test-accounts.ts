// 시험 계정(User.isTestAccount) — 에이전트가 운영에서 측정 · 회귀 질문을 할 때 쓰는 계정.
//
// - 권한: 일반 구성원과 같다(관리자 아님). 권한 판단(lib/objects/viewer.ts)은 이 계정을 구성원으로 센다.
// - 안 보이게: 구성원 목록 · @멘션 · 담당자 고르기 · 통계 · 설문 대상에서 뺀다 — ACTIVE_MEMBER_WHERE(lib/active-members.ts)가 기본으로 뺀다.
// - 알림: 받지도(푸시 · 이메일 · 벨) 만들지도 않는다.
// - AI 비용: AiUsage 에 그대로 남기되 회사 월 예산에서 뺀다. 하루 한도는 OMNIS_TEST_ACCOUNT_DAILY_KRW(기본 20,000원).
// - 로그인: 비밀번호 · 로그인 코드 · 소셜은 막고, 관리자가 발급한 MCP 토큰(ip.mcp_tokens)으로만 쓴다.
// 만들기 · 토큰 발급: scripts/create-test-account.ts
import { AsyncLocalStorage } from "node:async_hooks"
import { prisma } from "@/lib/db"

export const TEST_LABEL = "시험"

/** 시험 계정의 하루 AI 한도(원) */
export function testAccountDailyKrw(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.OMNIS_TEST_ACCOUNT_DAILY_KRW)
  return Number.isFinite(n) && n >= 0 ? n : 20_000
}

let cache: { at: number; ids: string[] } | null = null
const TTL_MS = 60_000

/** 시험 계정 id(1분 캐시) — 알림 받는 사람 거르기 · 회사 예산 합계에서 빼기에 쓴다 */
export async function testAccountIds(): Promise<string[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.ids
  const rows = await prisma.user.findMany({ where: { isTestAccount: true }, select: { id: true } })
  cache = { at: Date.now(), ids: rows.map((r) => r.id) }
  return cache.ids
}

/** 시험 계정인가(캐시) */
export async function isTestAccount(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  return (await testAccountIds()).includes(userId)
}

/** id 목록에서 시험 계정을 뺀다 */
export async function withoutTestAccounts<T extends string>(ids: readonly T[]): Promise<T[]> {
  if (ids.length === 0) return []
  const test = new Set(await testAccountIds())
  return test.size ? ids.filter((id) => !test.has(id)) : [...ids]
}

/** 활동 기록 · 사람 기록 where 조각 — 시험 계정이 남긴 행을 뺀다(사람 없는 행은 남긴다). 다른 NOT 과 함께 쓰지 않는다 */
export const NOT_BY_TEST_ACCOUNT = { NOT: { user: { is: { isTestAccount: true } } } } as const

/** 회사 AI 사용 합계에 들어갈 AiUsage 행 — 사람 없음(크론 · 분류) 또는 시험 계정이 아닌 사람 */
export async function companyUsageWhere(): Promise<{ OR: [{ userId: null }, { userId: { notIn: string[] } }] }> {
  return { OR: [{ userId: null }, { userId: { notIn: await testAccountIds() } }] }
}

// ─── 이 요청을 시험 계정이 하고 있나 ───
// MCP 입구 · 질문하기(토큰)가 시험 계정이면 이 안에서 돈다. 알림을 만드는 곳(createNotification · deliverPush)이 보고 건너뛴다 —
// 시험 계정의 글 · 업무 · 공유가 다른 사람에게 알림을 만들지 않게(받는 사람 쪽 거르기와 함께 두 겹).
const actor = new AsyncLocalStorage<{ test: true }>()

/** userId 가 시험 계정이면 fn 을 「시험 계정이 하는 중」 으로 돌린다 */
export async function runAsActor<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  return (await isTestAccount(userId)) ? actor.run({ test: true }, fn) : fn()
}

/** 지금 시험 계정의 요청 안인가 */
export const actingAsTestAccount = () => actor.getStore()?.test === true

/** 시험에서만 — 캐시를 비운다 */
export const resetTestAccountCache = () => {
  cache = null
}

/** 시험에서만 — 캐시를 직접 채운다(DB 없이) */
export const primeTestAccountCache = (ids: string[]) => {
  cache = { at: Date.now(), ids }
}
