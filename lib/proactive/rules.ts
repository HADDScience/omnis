// 옴니스가 먼저 말 거는 통로의 규칙 — 조용한 시간 · 보낼 시각 · 한도 · 무시 · 줄이기 · 묶음 순서 · 카드 글.
// DB 를 읽지 않는 순수 함수만 둔다. 시험: lib/proactive/rules.test.ts
// 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { SEOUL, addDays, fromWall, toWall, weekday, type WallTime } from "@/lib/calendar/time"
import type { PromptKind, PromptPayload } from "@/lib/schemas/omnis-prompt"

/** 한도 · 시각. AppSetting proactive.limits 에서 칸별로 덮어쓴다 */
export interface ProactiveLimits {
  /** 아침 묶음 한 번에 넣는 카드 수 */
  batchMax: number
  /** 묶음에서 펴 보이는 카드 수(나머지는 접는다) */
  batchOpen: number
  /** 바로 보내는 푸시 — 사람당 하루 */
  urgentPerDay: number
  /** 평일 보내기 시작 「시:분」, 조용한 시간 시작 「시:분」(한국 시각) */
  dayStart: [number, number]
  quietFrom: [number, number]
  /** 보낸 뒤 이만큼(주말 뺌) 답이 없으면 무시로 센다 */
  ignoreAfterHours: number
  /** 같은 건의 「나중에」 — 이 횟수를 넘으면 그 버튼을 뺀다 */
  laterMax: number
  /** 멈춤(level 3) 기간 */
  muteDays: number
}

export const DEFAULT_LIMITS: ProactiveLimits = {
  batchMax: 5,
  batchOpen: 3,
  urgentPerDay: 3,
  dayStart: [8, 30],
  quietFrom: [19, 0],
  ignoreAfterHours: 48,
  laterMax: 3,
  muteDays: 30,
}

const int = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined
const hm = (v: unknown): [number, number] | undefined =>
  Array.isArray(v) && v.length === 2 && int(v[0], 0, 23) !== undefined && int(v[1], 0, 59) !== undefined ? [v[0], v[1]] : undefined

/** AppSetting 값을 칸별로 검사해 덮어쓴다 — 잘못된 칸은 기본값 */
export function parseLimits(raw: unknown): ProactiveLimits {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  return {
    batchMax: int(r.batchMax, 1, 20) ?? DEFAULT_LIMITS.batchMax,
    batchOpen: int(r.batchOpen, 1, 20) ?? DEFAULT_LIMITS.batchOpen,
    urgentPerDay: int(r.urgentPerDay, 0, 20) ?? DEFAULT_LIMITS.urgentPerDay,
    dayStart: hm(r.dayStart) ?? DEFAULT_LIMITS.dayStart,
    quietFrom: hm(r.quietFrom) ?? DEFAULT_LIMITS.quietFrom,
    ignoreAfterHours: int(r.ignoreAfterHours, 1, 24 * 14) ?? DEFAULT_LIMITS.ignoreAfterHours,
    laterMax: int(r.laterMax, 0, 10) ?? DEFAULT_LIMITS.laterMax,
    muteDays: int(r.muteDays, 1, 365) ?? DEFAULT_LIMITS.muteDays,
  }
}

const isWeekend = (w: WallTime) => weekday(w) === 0 || weekday(w) === 6
const minutesOf = (w: WallTime) => w.hour * 60 + w.minute
const at = (w: WallTime, [h, m]: [number, number]): WallTime => ({ ...w, hour: h, minute: m, second: 0 })

/** 조용한 시간 — 평일 dayStart 전 · quietFrom 뒤, 토 · 일 종일(한국 시각) */
export function isQuietTime(now: Date, limits: ProactiveLimits = DEFAULT_LIMITS): boolean {
  const w = toWall(now, SEOUL)
  if (isWeekend(w)) return true
  const m = minutesOf(w)
  return m < limits.dayStart[0] * 60 + limits.dayStart[1] || m >= limits.quietFrom[0] * 60 + limits.quietFrom[1]
}

/** 지금 뒤의 첫 평일 아침(dayStart). 오늘이 평일이고 아직 아침 전이면 오늘 */
export function nextMorning(now: Date, limits: ProactiveLimits = DEFAULT_LIMITS): Date {
  const w = toWall(now, SEOUL)
  let d = at(w, limits.dayStart)
  if (fromWall(d, SEOUL) <= now) d = addDays(d, 1)
  while (isWeekend(d)) d = addDays(d, 1)
  return fromWall(d, SEOUL)
}

/** 보내도 되는 가장 이른 시각 — 조용한 시간이 아니면 지금 */
export function sendableAt(now: Date, limits: ProactiveLimits = DEFAULT_LIMITS): Date {
  return isQuietTime(now, limits) ? nextMorning(now, limits) : now
}

/** a 부터 b 까지의 시간 중 토 · 일(한국 날짜)을 뺀 밀리초 */
export function weekdayMsBetween(a: Date, b: Date): number {
  if (b <= a) return 0
  let total = 0
  let cur = a
  while (cur < b) {
    const w = toWall(cur, SEOUL)
    const nextDay = fromWall(addDays({ ...w, hour: 0, minute: 0, second: 0 }, 1), SEOUL)
    const end = nextDay < b ? nextDay : b
    if (!isWeekend(w)) total += end.getTime() - cur.getTime()
    cur = end
  }
  return total
}

/** 보낸 뒤 답 없이 정한 시간(주말 뺌)이 지났다 */
export function isIgnored(sentAt: Date, now: Date, limits: ProactiveLimits = DEFAULT_LIMITS): boolean {
  return weekdayMsBetween(sentAt, now) >= limits.ignoreAfterHours * 3600_000
}

/** 바로 보내도 되는가 — 조용한 시간이 아니고 오늘 바로 보낸 수가 한도 아래 */
export function urgentAllowed(sentTodayUrgent: number, now: Date, limits: ProactiveLimits = DEFAULT_LIMITS): boolean {
  return !isQuietTime(now, limits) && sentTodayUrgent < limits.urgentPerDay
}

// ─── 줄이기 ───────────────────────────────────────────

export interface PrefState {
  level: number
  ignoredStreak: number
  lastSentAt: Date | null
  mutedUntil: Date | null
}

export const NEW_PREF: PrefState = { level: 0, ignoredStreak: 0, lastSentAt: null, mutedUntil: null }

/** 사람이 설정에서 끈 종류 — 멈춤인데 풀릴 시각이 없다 */
export const isTurnedOff = (p: PrefState) => p.level >= 3 && p.mutedUntil === null

/** 연속 무시 수 → 단계. 0~2 보통 · 3~5 이틀에 한 번 · 6~9 월요일만 · 10 이상 멈춤 */
export function levelForStreak(streak: number): number {
  return streak >= 10 ? 3 : streak >= 6 ? 2 : streak >= 3 ? 1 : 0
}

/** 검토 요청은 멈춤까지 가지 않는다 — 계속 알리고, 늦어지면 맡긴 사람에게 넘긴다(PR4) */
const maxLevelOf = (kind: PromptKind) => (kind === "review_request" ? 2 : 3)

/** 무시 한 번 */
export function afterIgnored(p: PrefState, kind: PromptKind, now: Date, limits: ProactiveLimits = DEFAULT_LIMITS): PrefState {
  if (isTurnedOff(p)) return p
  const ignoredStreak = p.ignoredStreak + 1
  const level = Math.min(Math.max(p.level, levelForStreak(ignoredStreak)), maxLevelOf(kind))
  const mutedUntil = level >= 3 ? (p.level >= 3 && p.mutedUntil ? p.mutedUntil : new Date(now.getTime() + limits.muteDays * 86_400_000)) : null
  return { ...p, ignoredStreak, level, mutedUntil }
}

/** 답 한 번 — 무시 수를 비우고 한 단계 내린다 */
export function afterAnswered(p: PrefState): PrefState {
  if (isTurnedOff(p)) return p
  const level = Math.max(0, p.level - 1)
  return { ...p, ignoredStreak: 0, level, mutedUntil: level >= 3 ? p.mutedUntil : null }
}

/** 멈춤이 풀렸으면 월요일만으로 돌아온다 */
export function effectivePref(p: PrefState, now: Date): PrefState {
  if (p.level >= 3 && p.mutedUntil && p.mutedUntil <= now) return { ...p, level: 2, mutedUntil: null }
  return p
}

/** 오늘 이 종류를 묶음에 넣어도 되는가 */
export function levelAllows(p: PrefState, now: Date): boolean {
  const e = effectivePref(p, now)
  if (e.level <= 0) return true
  if (e.level >= 3) return false
  const today = toWall(now, SEOUL)
  if (e.level === 2) return weekday(today) === 1
  // 이틀에 한 번 — 마지막으로 보낸 한국 날짜에서 이틀이 지났는가
  if (!e.lastSentAt) return true
  const last = toWall(e.lastSentAt, SEOUL)
  const dayStart = (w: WallTime) => Date.UTC(w.year, w.month - 1, w.day)
  return (dayStart(today) - dayStart(last)) / 86_400_000 >= 2
}

// ─── 묶음 ─────────────────────────────────────────────

/** 묶음 안 순서 — 내가 검토할 것 → 늦어진 검토 → 완료 확인 → 업무 연결 → 제안 → 어제 붙인 것 */
const KIND_ORDER: Record<PromptKind, number> = {
  review_request: 0,
  review_escalation: 1,
  confirm_done: 2,
  route_ask: 3,
  new_task_ask: 4,
  proposal: 5,
  route_attached: 6,
  classify_check: 7,
}
const PROPOSALS_PER_BATCH = 3

export interface BatchCandidate {
  id: string
  kind: PromptKind
  priority: number
  createdAt: Date
}

/** 보낼 것 고르기 — 급한 것 · 종류 순서 · 오래된 순, 제안은 세 장까지, 모두 batchMax 장까지 */
export function pickBatch<T extends BatchCandidate>(items: T[], limits: ProactiveLimits = DEFAULT_LIMITS): T[] {
  const sorted = [...items].sort(
    (a, b) => a.priority - b.priority || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.createdAt.getTime() - b.createdAt.getTime(),
  )
  const out: T[] = []
  let proposals = 0
  for (const it of sorted) {
    if (out.length >= limits.batchMax) break
    if (it.kind === "proposal" && proposals >= PROPOSALS_PER_BATCH) continue
    if (it.kind === "proposal") proposals++
    out.push(it)
  }
  return out
}

/** 옴니스 방에 남기는 글 한 줄 — 한 건이면 그 질문, 여러 건이면 건수 */
export function batchText(questions: string[]): string {
  return questions.length === 1 ? questions[0] : `확인할 게 ${questions.length}건 있어요.`
}

// ─── 카드 글(틀) ───────────────────────────────────────

/** 인용 한 줄 — 60자, 넘으면 말줄임 */
export function quoteLine(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** 완료 확인 다시 묻기. 「아직이요」 를 laterMax 번 넘게 눌렀으면 그 버튼을 뺀다 */
export function confirmDonePayload(input: {
  taskId: string
  taskName: string
  laterCount: number
  quote?: { text: string; messageId?: string; author?: string; at?: string } | null
  limits?: ProactiveLimits
}): PromptPayload {
  const limits = input.limits ?? DEFAULT_LIMITS
  const options: PromptPayload["options"] = [{ key: "confirm_done", label: "완료로 표시" }]
  if (input.laterCount < limits.laterMax) options.push({ key: "later", label: "아직이요" })
  return {
    question: `「${input.taskName}」 이제 끝났나요?`,
    ...(input.quote ? { quote: { ...input.quote, text: quoteLine(input.quote.text) } } : {}),
    options,
    taskId: input.taskId,
    taskName: input.taskName,
  }
}

/**
 * 같은 일로 두 번 묻지 않게. 미룬 시각을 넣어, 다시 미루면 새 줄이 된다.
 * seq 는 같은 미룸에서 몇 번째로 묻는지 — 무시해서 거둔 뒤 다시 물을 때 1 씩 는다
 */
export const confirmDoneKey = (notificationId: string, snoozedUntil: Date, seq = 0) =>
  `confirm_done:${notificationId}:${snoozedUntil.toISOString()}${seq > 0 ? `:${seq}` : ""}`
