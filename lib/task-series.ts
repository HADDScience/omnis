// 반복 업무 규칙(2026-12-30) — 회차 날짜 · 담당 순서 · 언제 만드는가. 순수 모듈(화면 · 서버 · 시험이 같이 쓴다).
//
// 날짜는 모두 서울 날짜 YYYY-MM-DD 글자다. 시각을 섞지 않아 서버(UTC)와 브라우저의 시간대에 밀리지 않는다.
//   - 매월: 첫 마감일의 「일」 을 지킨다. 그 날이 없는 달(29 · 30 · 31일)은 그달 마지막 날, 다음 달은 다시 원래 날로
//   - 업무는 차례가 오면 만든다: 첫 회차는 지시할 때, 다음부터는 앞 회차 마감 다음 날. 건너뛴 회차도 앞 회차로 센다(주기가 흐트러지지 않게)

export const SERIES_FREQS = ["WEEKLY", "BIWEEKLY", "MONTHLY"] as const
export type SeriesFreq = (typeof SERIES_FREQS)[number]
export const SERIES_FREQ_LABEL: Record<SeriesFreq, string> = { WEEKLY: "매주", BIWEEKLY: "격주", MONTHLY: "매월" }
/** 한 번에 잡을 수 있는 회차 — 매주로 1년 남짓 */
export const MAX_ROUNDS = 60

export interface RoundPlan {
  /** 마감일 — 서울 날짜 */
  dueDate: string
  assigneeIds: string[]
  skipped: boolean
}

export interface SeriesPlan {
  freq: SeriesFreq
  /** 회차마다 한 명씩 돌아가며 */
  rotate: boolean
  rounds: RoundPlan[]
}

/** 「업무 지시」 폼이 업무 등록 창에 넘기는 값 — `/업무 …` 한 줄로는 전하지 못하는 것(여러 담당 · 반복) */
export interface TaskPlan {
  title: string
  ownerIds: string[]
  series: SeriesPlan | null
}

const pad = (n: number) => String(n).padStart(2, "0")
const parts = (ymd: string) => ymd.split("-").map(Number) as [number, number, number]
const toYmd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`

/** 달력에 있는 날짜인가(2027-02-30 은 아니다) */
export function isYmd(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false
  const [y, m, d] = parts(v)
  return y >= 2000 && toYmd(new Date(Date.UTC(y, m - 1, d))) === v
}

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = parts(ymd)
  return toYmd(new Date(Date.UTC(y, m - 1, d + days)))
}

/** 지금 서울 날짜 */
export function seoulToday(now: Date = new Date()): string {
  return toYmd(new Date(now.getTime() + 9 * 3600_000))
}

/** 마감 시각 — 서울 그날 23:59:59 */
export function deadlineAt(ymd: string): Date {
  return new Date(`${ymd}T23:59:59+09:00`)
}

/** i번째(0부터) 회차의 마감일 */
export function nthDueDate(start: string, freq: SeriesFreq, i: number): string {
  if (freq !== "MONTHLY") return addDays(start, i * (freq === "WEEKLY" ? 7 : 14))
  const [y, m, d] = parts(start)
  const last = new Date(Date.UTC(y, m - 1 + i + 1, 0)).getUTCDate()
  return toYmd(new Date(Date.UTC(y, m - 1 + i, Math.min(d, last))))
}

export type SeriesEnd = { count: number } | { until: string }

/** 회차 목록 — 끝(횟수 · 날짜)까지, 많아도 MAX_ROUNDS. rotate 면 owners 순서대로 한 명씩 */
export function buildRounds(input: { start: string; freq: SeriesFreq; end: SeriesEnd; owners: string[]; rotate: boolean }): RoundPlan[] {
  const { start, freq, end, owners, rotate } = input
  if (!isYmd(start) || owners.length === 0) return []
  const max = "count" in end ? Math.min(Math.floor(end.count) || 0, MAX_ROUNDS) : MAX_ROUNDS
  const out: RoundPlan[] = []
  for (let i = 0; i < max; i++) {
    const dueDate = nthDueDate(start, freq, i)
    if ("until" in end && (!isYmd(end.until) || dueDate > end.until)) break
    out.push({ dueDate, assigneeIds: rotate ? [owners[i % owners.length]] : [...owners], skipped: false })
  }
  return out
}

/** 회차 목록이 쓸 수 있는가 — 안 되면 까닭 */
export function roundsProblem(rounds: RoundPlan[]): string | null {
  if (rounds.length === 0) return "회차가 없습니다"
  if (rounds.length > MAX_ROUNDS) return `회차는 ${MAX_ROUNDS}번까지입니다`
  if (rounds.every((r) => r.skipped)) return "모든 회차를 건너뛰었습니다"
  for (const [i, r] of rounds.entries()) {
    if (!isYmd(r.dueDate)) return `${i + 1}회차 마감일을 확인해 주세요`
    if (i > 0 && r.dueDate <= rounds[i - 1].dueDate) return `${i + 1}회차 마감일이 앞 회차보다 늦어야 합니다`
    if (!r.skipped && r.assigneeIds.length === 0) return `${i + 1}회차 담당이 없습니다`
  }
  return null
}

/** 지금 만들 차례인 회차의 자리(0부터). rounds 는 회차 순서. 밀린 회차가 여럿이면 모두 나온다 */
export function dueRoundIndexes(rounds: { dueDate: string; skipped: boolean; createdTaskAt: Date | null }[], today: string): number[] {
  return rounds.flatMap((r, i) => (!r.skipped && !r.createdTaskAt && (i === 0 || addDays(rounds[i - 1].dueDate, 1) <= today) ? [i] : []))
}

const DAYS = ["일", "월", "화", "수", "목", "금", "토"]
/** 1/8 (금) — 올해가 아니면 해를 붙인다 */
export function dueLabel(ymd: string, today: string = seoulToday()): string {
  const [y, m, d] = parts(ymd)
  const day = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${ymd.slice(0, 4) === today.slice(0, 4) ? "" : `${y}. `}${m}/${d} (${day})`
}
