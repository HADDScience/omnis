// 「오늘 할 일」 시트의 규칙 — DB 를 읽지 않는 순수 함수만 둔다. 시험: ./rules.test.ts
// 설계: ~/work/omnis-reports/ask-dm-261216.md 「방향 바뀜」 · 계약: today-sheet/api.md
// 결정(2026-12-16, 정우창): 옴니스 DM 카드 대신 바텀 시트의 두 덱 —
//   오늘 할 일(브리핑): 내 업무마다 답할 것 · 정할 것 · 답 기다리는 것 · 하기로 한 것
//   대화 확인(리뷰): 묶음 + 사실 한 줄, 후보는 섞고 AI 판단 · 순위는 내보내지 않는다. 답은 사람 정답(RouteLabel)에만
import type { Act } from "@/lib/objects/classify/route-rules"

const DAY = 86_400_000
const KST = 9 * 3600_000

/** 서울 날짜 YYYY-MM-DD */
export function seoulDate(d: Date): string {
  return new Date(d.getTime() + KST).toISOString().slice(0, 10)
}

// ─── 조각 id ──────────────────────────────────────────

/** 조각 id — gold-120 과 같은 꼴. 본문 「글#b시작-끝」, 첨부(파일을 알면) 「글#f파일」, route 기록의 첨부 「글#m순번」 */
export function pieceKey(
  messageId: string,
  p: {
    from: "body" | "media"
    start: number | null
    end: number | null
    fileId?: string | null
    mediaIndex?: number
  }
): string {
  if (p.from === "body") return `${messageId}#b${p.start ?? 0}-${p.end ?? 0}`
  if (p.fileId) return `${messageId}#f${p.fileId}`
  return `${messageId}#m${p.mediaIndex ?? 0}`
}

/** 짧은 해시 — 카드 · 항목 id */
export function shortHash(s: string): string {
  let h = 2166136261
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0
  return h.toString(36)
}

// ─── 물을 사람 (대화 확인) ────────────────────────────

export const REVIEW_WHY = [
  "question",
  "request",
  "mention",
  "assignee",
  "author",
] as const
export type ReviewWhy = (typeof REVIEW_WHY)[number]

export interface AskerInput {
  authorId: string
  /** 이 조각이 질문 · 요청이면 그 받는 사람(@ · 호칭 · 이름) */
  asked: string[]
  act: Act
  /** 그 밖에 부른 사람 — 질문 · 요청이 아닌 글 */
  mentioned: string[]
  /** AI 가 고른 후보 업무의 담당자(묻기일 때만) */
  assignees: string[]
}

/** 물을 사람 차례 — 질문 · 요청을 받은 사람 → 부른 사람 → 담당자 → 글쓴이. 같은 사람은 앞 자리 하나만 */
export function askerOrder(
  i: AskerInput
): { userId: string; why: ReviewWhy }[] {
  const out: { userId: string; why: ReviewWhy }[] = []
  const add = (userId: string, why: ReviewWhy) => {
    if (userId && !out.some((o) => o.userId === userId))
      out.push({ userId, why })
  }
  const askWhy: ReviewWhy = i.act === "질문" ? "question" : "request"
  if (i.act === "질문" || i.act === "요청")
    for (const u of i.asked) if (u !== i.authorId) add(u, askWhy)
  for (const u of i.mentioned) if (u !== i.authorId) add(u, "mention")
  for (const u of i.assignees) add(u, u === i.authorId ? "author" : "assignee")
  add(i.authorId, "author")
  return out
}

/** 대표님 — 직함에 「대표」 또는 CEO */
export const isCeoTitle = (...titles: (string | null | undefined)[]) =>
  titles.some((t) => !!t && /대표|CEO/i.test(t))

// ─── 대화 확인 하루 건수 ──────────────────────────────

export const REVIEW_MAX = 5
export const REVIEW_MIN = 3

/** 오늘 대화 확인 건수 — 어제 덱을 하나도 답하지 않았으면 어제보다 1 줄여 3 까지, 답했으면 5 */
export function reviewQuota(
  prev: { quota: number; shown: number; answered: number } | null
): number {
  if (!prev || prev.shown === 0 || prev.answered > 0) return REVIEW_MAX
  return Math.max(REVIEW_MIN, prev.quota - 1)
}

// ─── 후보 ─────────────────────────────────────────────

export const CANDIDATES_MAX = 5
export const CANDIDATES_MIN = 3

/** 조각 하나의 후보 — 쓸 수 있는 것만, AI 가 고른 것은 꼭 넣고 앞에서부터 5개. 3개가 안 되면 null */
export function pickCandidates(
  ranked: string[],
  chosen: string | null,
  usable: (taskId: string) => boolean
): string[] | null {
  const ids = [
    ...new Set([
      ...(chosen && usable(chosen) ? [chosen] : []),
      ...ranked.filter(usable),
    ]),
  ].slice(0, CANDIDATES_MAX)
  return ids.length >= CANDIDATES_MIN ? ids : null
}

/** 묶음의 후보 — 조각마다의 후보를 자리 점수(앞일수록 큼)로 더해 5개 */
export function mergeCandidates(lists: string[][]): string[] {
  const score = new Map<string, number>()
  for (const l of lists)
    l.forEach((id, i) =>
      score.set(id, (score.get(id) ?? 0) + (CANDIDATES_MAX - i))
    )
  return [...score.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, CANDIDATES_MAX)
    .map(([id]) => id)
}

/** 같은 씨앗이면 같은 차례 — 다시 그려도 순서가 바뀌지 않고, 순위는 드러나지 않는다 */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++)
    h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0
  const rnd = () => {
    h = (Math.imul(h ^ (h >>> 15), 2246822507) + 0x6d2b79f5) >>> 0
    return h / 4294967296
  }
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// ─── 묶음 ─────────────────────────────────────────────

export const BUNDLE_GAP_MS = 3 * 3600_000
export const BUNDLE_MAX_MESSAGES = 3

export interface BundlePiece {
  key: string
  userId: string
  roomId: string
  authorId: string
  messageId: string
  at: Date
}

/**
 * 같은 받는 사람 · 같은 방 · 같은 글쓴이 · 서울 같은 날 · 앞 글과 3시간 안이면 한 묶음(글 3개까지).
 * 같은 글의 조각은 늘 같은 묶음이다. 묶음 안은 시간 순, 묶음 차례는 마지막 글이 최근인 것부터.
 */
export function bundlePieces<T extends BundlePiece>(
  pieces: readonly T[]
): T[][] {
  const sorted = [...pieces].sort(
    (a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key)
  )
  const groups: T[][] = []
  const open = new Map<string, T[]>()
  for (const p of sorted) {
    const k = `${p.userId}|${p.roomId}|${p.authorId}|${seoulDate(p.at)}`
    const g = open.get(k)
    const msgs = g ? new Set(g.map((x) => x.messageId)) : null
    const last = g?.[g.length - 1]
    const fits =
      g &&
      last &&
      (msgs!.has(p.messageId) ||
        (p.at.getTime() - last.at.getTime() <= BUNDLE_GAP_MS &&
          msgs!.size < BUNDLE_MAX_MESSAGES))
    if (fits) g!.push(p)
    else {
      const ng = [p]
      groups.push(ng)
      open.set(k, ng)
    }
  }
  return groups.sort(
    (a, b) => b[b.length - 1].at.getTime() - a[a.length - 1].at.getTime()
  )
}

// ─── 사실 한 줄 ───────────────────────────────────────

export interface FactMessage {
  id: string
  authorId: string
  at: Date
}

export const PEER_GAP_MS = 10 * 60_000

/**
 * 사실 한 줄 — 받는 사람(me)과 말을 주고받은 사람의 글 중, 묶음 마지막 글보다 먼저 같은 날 쓴 가장 늦은 것.
 * 주고받음 = 그 사람 글 바로 다음에 me 가 10분 안에 이어 쓴 적이 있다. me 의 글 · 묶음 안 글은 쓰지 않는다. 없으면 null.
 * day 는 그 방의 그날 글(시간 순, 지운 글 · 시스템 글 빼고)
 */
export function pickFact<T extends FactMessage>(
  day: readonly T[],
  me: string,
  bundleIds: ReadonlySet<string>,
  lastAt: Date
): T | null {
  const peers = new Set<string>()
  for (let i = 1; i < day.length; i++) {
    const a = day[i - 1]
    const b = day[i]
    if (
      b.authorId === me &&
      a.authorId !== me &&
      b.at.getTime() - a.at.getTime() <= PEER_GAP_MS
    )
      peers.add(a.authorId)
  }
  let out: T | null = null
  for (const m of day) {
    if (m.at.getTime() >= lastAt.getTime()) break
    if (bundleIds.has(m.id) || m.authorId === me || !peers.has(m.authorId))
      continue
    if (seoulDate(m.at) !== seoulDate(lastAt)) continue
    out = m
  }
  return out
}

// ─── 오늘 할 일 — 항목 ────────────────────────────────

export const ITEM_KINDS = ["decide", "answer", "wait", "promise"] as const
export type ItemKind = (typeof ITEM_KINDS)[number]

/** 하겠다고 한 말 — 「하겠습니다 · 할게요 · 드리겠습니다 · 보내겠 · 추가하겠」 */
const PROMISE_RE =
  /(?:하겠습니다|할게요|할께요|드리겠습니다|드릴게요|보내겠|추가하겠|올리겠|챙기겠|준비하겠|확인하겠|진행하겠)/
/** 고르라는 물음 — 「A/B/C 중」 「어느」 「어떤」 「뭘로」 「할까요」 */
const DECIDE_RE =
  /(?:어느|어떤|뭘로|무엇으로|중에|중\s?어디|할까요|으로\s?할지|아니면|or\b|\/)/i

export const isPromise = (text: string) => PROMISE_RE.test(text)
export const looksDecide = (text: string) => DECIDE_RE.test(text)

export interface ThreadMessage {
  id: string
  authorId: string
  at: Date
  text: string
  act: Act
  /** 받는 사람(@ · 호칭 · 이름). 비면 업무의 상대로 본다 */
  to: string[]
}

export interface TaskPeople {
  assignees: string[]
  instructorId: string | null
}

/** 받는 사람이 비었을 때 — 업무의 상대. 내가 담당이면 지시자, 내가 지시자면 담당, 그 밖이면 둘 다 */
export function counterparts(authorId: string, t: TaskPeople): string[] {
  const set = new Set<string>()
  if (t.assignees.includes(authorId)) {
    if (t.instructorId) set.add(t.instructorId)
  } else if (t.instructorId === authorId) {
    for (const a of t.assignees) set.add(a)
  } else {
    for (const a of t.assignees) set.add(a)
    if (t.instructorId) set.add(t.instructorId)
  }
  set.delete(authorId)
  return [...set]
}

export interface RuleItem {
  kind: ItemKind
  messageId: string
  authorId: string
  /** wait · promise — 받는 사람 */
  toId: string | null
  at: Date
  text: string
}

export const PROMISE_DAYS = 7
export const WIDE_WAIT_DAYS = 14

/**
 * 한 업무 스레드에서 me 의 항목을 뽑는다(모델 없이). thread 는 시간 순.
 * - answer · decide: 남이 me 에게 물었거나(질문) 맡겼고(요청), 그 뒤 me 가 이 업무에 글을 쓰지 않았다
 * - wait: me 가 물었고, 그 뒤 받은 사람이 이 업무에 글을 쓰지 않았다
 *   (wide 면 받은 사람이 글을 썼어도 남긴다 — 「내일 전화미팅 합시다」 처럼 답이 아닌 글이 많아 모델이 가린다. 최근 14일만)
 * - promise: me 가 최근 7일 안에 하겠다고 했고, 그 뒤 me 가 완료를 알리지 않았다
 */
export function threadItems(
  thread: readonly ThreadMessage[],
  me: string,
  task: TaskPeople,
  now: Date,
  opts: { wide?: boolean } = {}
): RuleItem[] {
  const out: RuleItem[] = []
  for (let i = 0; i < thread.length; i++) {
    const m = thread[i]
    const after = thread.slice(i + 1)
    const asks = m.act === "질문" || m.act === "요청"
    const to = m.to.length ? m.to : asks ? counterparts(m.authorId, task) : []
    if (m.authorId !== me) {
      if (!asks || !to.includes(me)) continue
      if (after.some((x) => x.authorId === me)) continue
      out.push({
        kind: m.act === "질문" && looksDecide(m.text) ? "decide" : "answer",
        messageId: m.id,
        authorId: m.authorId,
        toId: me,
        at: m.at,
        text: m.text,
      })
      continue
    }
    if (asks && to.length) {
      const toId = to[0]
      const replied = after.some((x) => to.includes(x.authorId))
      if (
        replied &&
        (!opts.wide || now.getTime() - m.at.getTime() > WIDE_WAIT_DAYS * DAY)
      )
        continue
      out.push({
        kind: "wait",
        messageId: m.id,
        authorId: me,
        toId,
        at: m.at,
        text: m.text,
      })
      continue
    }
    if (
      isPromise(m.text) &&
      now.getTime() - m.at.getTime() <= PROMISE_DAYS * DAY
    ) {
      if (after.some((x) => x.authorId === me && x.act === "완료")) continue
      out.push({
        kind: "promise",
        messageId: m.id,
        authorId: me,
        toId: to[0] ?? counterparts(me, task)[0] ?? null,
        at: m.at,
        text: m.text,
      })
    }
  }
  return out
}

const KIND_RANK: Record<ItemKind, number> = {
  decide: 0,
  answer: 1,
  wait: 2,
  promise: 3,
}

/** 업무 안 차례 — 정할 것 → 답할 것 → 답 기다리는 것 → 하기로 한 것, 같은 종류는 오래된 것부터 */
export function sortItems<T extends { kind: ItemKind; at: Date }>(
  items: readonly T[]
): T[] {
  return [...items].sort(
    (a, b) =>
      KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.at.getTime() - b.at.getTime()
  )
}

export type TaskChip = "marked_done" | "overdue" | "due_soon" | "new_reply" | null

/** 카드 위 표식 — 끝남으로 표시됨(그래도 열린 항목이 있다) · 마감 지남 · 3일 안 마감 · 어제 이후 남의 새 글 */
export function taskChip(
  due: Date | null,
  lastOtherAt: Date | null,
  now: Date,
  done = false
): TaskChip {
  if (done) return "marked_done"
  if (due && due.getTime() < now.getTime()) return "overdue"
  if (due && due.getTime() - now.getTime() <= 3 * DAY) return "due_soon"
  if (
    lastOtherAt &&
    lastOtherAt.getTime() >= seoulDayStartOf(now).getTime() - DAY
  )
    return "new_reply"
  return null
}

function seoulDayStartOf(d: Date): Date {
  return new Date(Date.parse(`${seoulDate(d)}T00:00:00+09:00`))
}

/**
 * 업무 점수 — 정할 것 · 답할 것이 있으면 100, 마감 지남 80 / 3일 안 50, 어제 이후 남의 새 글 30,
 * 가장 오래 기다린 질문 일수 × 2(최대 20). 높은 것부터 놓는다.
 */
export function urgency(
  t: { items: { kind: ItemKind; at: Date }[]; chip: TaskChip },
  now: Date
): number {
  let s = 0
  if (t.items.some((i) => i.kind === "decide" || i.kind === "answer")) s += 100
  if (t.chip === "overdue") s += 80
  if (t.chip === "due_soon") s += 50
  if (t.chip === "new_reply") s += 30
  const oldest = Math.min(...t.items.map((i) => i.at.getTime()))
  if (Number.isFinite(oldest))
    s += Math.min(20, Math.floor((now.getTime() - oldest) / DAY) * 2)
  return s
}

export const BRIEF_MAX_TASKS = 8

/** 항목 id — 같은 글 · 같은 종류는 날이 바뀌어도 같은 id(답 · 처리 기록이 이어진다) */
export const itemKey = (kind: ItemKind, messageId: string) =>
  `${kind}:${messageId}`

// ─── 푸시 ─────────────────────────────────────────────

/** 「오늘 업무 N건 · 대화 확인 M건」 — 0건인 쪽은 뺀다. 둘 다 0 이면 null(보내지 않는다) */
export function pushText(brief: number, review: number): string | null {
  const parts = [
    brief ? `오늘 업무 ${brief}건` : "",
    review ? `대화 확인 ${review}건` : "",
  ].filter(Boolean)
  return parts.length ? parts.join(" · ") : null
}
