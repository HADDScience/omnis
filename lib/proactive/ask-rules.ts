// 분류 확인(「어느 일 얘기인가요?」)의 규칙 — 조각 id · 물을 사람 · 하루 건수 · 후보 고르기 · 섞기 · 카드 글.
// DB 를 읽지 않는 순수 함수만 둔다. 시험: lib/proactive/ask-rules.test.ts
// 결정(2026-12-16): 옴니스 DM 으로 묻고, 사람 정답만 쌓는다. 업무 연결은 바꾸지 않는다. AI 판단 · 순위는 보이지 않는다.
import type { ClassifyWhy } from "@/lib/schemas/omnis-prompt"
import type { PrefState } from "./rules"

// ─── 조각 id ──────────────────────────────────────────

/**
 * 조각 id — gold-120 과 같은 꼴. 본문 「글#b시작-끝」, 첨부(파일을 알면) 「글#f파일」, route 기록의 첨부(파일을 모름) 「글#m순번」
 */
export function pieceKey(messageId: string, p: { from: "body" | "media"; start: number | null; end: number | null; fileId?: string | null; mediaIndex?: number }): string {
  if (p.from === "body") return `${messageId}#b${p.start ?? 0}-${p.end ?? 0}`
  if (p.fileId) return `${messageId}#f${p.fileId}`
  return `${messageId}#m${p.mediaIndex ?? 0}`
}

/** 카드 · 사람 정답이 쓰는 dedupeKey — 같은 조각은 한 사람에게 한 번만 */
export const classifyKey = (key: string, userId: string) => `classify:${key}:${userId}`

// ─── 물을 사람 ────────────────────────────────────────

export interface AskerInput {
  authorId: string
  /** 이 조각이 질문 · 요청이면 그 받는 사람(@ · 호칭 · 이름). 질문도 요청도 아니고 부르기만 했으면 mention 에 */
  asked: string[]
  act: "질문" | "요청" | "완료" | "보고"
  /** 그 밖에 부른 사람(@ 언급) — 질문 · 요청이 아닌 글 */
  mentioned: string[]
  /** AI 가 고른 후보 업무의 담당자(묻기일 때만 — 새 업무면 비어 있다) */
  assignees: string[]
}

/**
 * 물을 사람 차례 — 질문 · 요청을 받은 사람 → 부른 사람 → 담당자 → 글쓴이. 같은 사람은 앞 자리 하나만.
 * 고르는 쪽(pickAsker)이 대표님 · 방 밖 · 받지 않는 사람을 걸러 첫 사람을 쓴다.
 */
export function askerOrder(i: AskerInput): { userId: string; why: ClassifyWhy }[] {
  const out: { userId: string; why: ClassifyWhy }[] = []
  const add = (userId: string, why: ClassifyWhy) => {
    if (userId && !out.some((o) => o.userId === userId)) out.push({ userId, why })
  }
  const askWhy: ClassifyWhy = i.act === "질문" ? "question" : "request"
  if (i.act === "질문" || i.act === "요청") for (const u of i.asked) if (u !== i.authorId) add(u, askWhy)
  for (const u of i.mentioned) if (u !== i.authorId) add(u, "mention")
  for (const u of i.assignees) add(u, u === i.authorId ? "author" : "assignee")
  add(i.authorId, "author")
  return out
}

/** 차례에서 첫 사람 — ok 가 거르는 사람(대표님 · 방 밖 · 받지 않는 사람)을 건너뛴다 */
export function pickAsker(order: { userId: string; why: ClassifyWhy }[], ok: (userId: string) => boolean): { userId: string; why: ClassifyWhy } | null {
  return order.find((o) => ok(o.userId)) ?? null
}

/** 대표님 — 직함(User.position · StaffProfile.position)에 「대표」 또는 CEO */
export const isCeoTitle = (...titles: (string | null | undefined)[]) => titles.some((t) => !!t && /대표|CEO/i.test(t))

// ─── 하루 건수 ────────────────────────────────────────

export const ASK_PER_DAY_MAX = 5
export const ASK_PER_DAY_MIN = 3

/** 하루에 묻는 건수 — 보통 5, 묶음을 무시할 때마다 1 씩 줄여 3 까지. 그 아래는 줄이기 단계(rules.ts levelAllows)가 날짜를 거른다 */
export function askPerDay(p: PrefState): number {
  return Math.max(ASK_PER_DAY_MIN, ASK_PER_DAY_MAX - p.ignoredStreak)
}

// ─── 후보 ─────────────────────────────────────────────

export const CANDIDATES_MAX = 5
export const CANDIDATES_MIN = 3

/**
 * 카드에 보일 후보 — 기록의 후보(임베딩 순 + 기다리는 질문 · 방 최근 업무)에서 쓸 수 있는 것만, AI 가 고른 것은 꼭 넣고 앞에서부터 5개까지.
 * 3개가 안 되면 null(묻지 않는다). 차례는 seededShuffle 이 섞는다.
 */
export function pickCandidates(ranked: string[], chosen: string | null, usable: (taskId: string) => boolean): string[] | null {
  const ids = [...new Set([...(chosen && usable(chosen) ? [chosen] : []), ...ranked.filter(usable)])].slice(0, CANDIDATES_MAX)
  return ids.length >= CANDIDATES_MIN ? ids : null
}

/** 같은 씨앗이면 같은 차례 — 다시 그려도 순서가 바뀌지 않고, 순위는 드러나지 않는다 */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0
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

// ─── 카드 글 ──────────────────────────────────────────

export const CLASSIFY_QUESTION = "어느 일 얘기인가요?"

const COUNT_WORD = ["", "한", "두", "세", "네", "다섯"]

/** 브리핑 한 줄 — 「전사방 글 네 건, 어느 일 얘기인지 골라 주세요.」 방이 여럿이면 방 이름 없이 */
export function classifyBriefing(n: number, rooms: string[]): string {
  const where = new Set(rooms).size === 1 ? `${rooms[0]} 글` : "글"
  return `${where} ${COUNT_WORD[n] ?? n} 건, 어느 일 얘기인지 골라 주세요.`
}

/** 답 키 → 사람 정답 */
export function choiceOf(answer: string): { choice: "task" | "new" | "not_work" | "unknown" | "later"; cand: number | null } | null {
  const m = /^c([1-5])$/.exec(answer)
  if (m) return { choice: "task", cand: Number(m[1]) - 1 }
  if (answer === "new_task") return { choice: "new", cand: null }
  if (answer === "not_work") return { choice: "not_work", cand: null }
  if (answer === "unknown") return { choice: "unknown", cand: null }
  if (answer === "later") return { choice: "later", cand: null }
  return null
}
