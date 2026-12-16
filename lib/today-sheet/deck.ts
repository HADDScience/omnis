// 오늘 아침 시트 — 덱 순서 · 남은 장수 · 조각 강조 · 후보 섞기 · 대화 모양 바꾸기(순수 함수). 화면: components/today-sheet/*
import type { ConversationPage, Deck, ReviewCard, ReviewCandidate, ReviewMessage, ReviewPiece, TodaySheet, TodayTask } from "./types"

/** 사람이 이 시트에서 한 일 — 서버가 다시 내려주기 전까지 화면이 들고 있는다 */
export interface Progress {
  /** 업무 항목 id → 보낸 말(또는 「답 받음」 · 「해당 없음」) */
  answered: Record<string, string>
  /** 대화 확인 카드(가른 카드는 `카드id:글id`) → 고른 것 */
  picked: Record<string, string>
  /** 「나중에」로 넘긴 카드 id */
  later: Record<string, true>
  /** 「글마다 달라요」로 가른 묶음 카드 id */
  split: Record<string, true>
}

export const emptyProgress = (): Progress => ({ answered: {}, picked: {}, later: {}, split: {} })

export type ReviewDeckCard = {
  type: "review"
  id: string
  card: ReviewCard
  messages: ReviewMessage[]
  /** 가른 카드만 — 이 글의 조각 key. 없으면 카드 전부(계약: pieceKeys 생략) */
  pieceKeys?: string[]
}

export type Card = { type: "task"; id: string; task: TodayTask } | ReviewDeckCard | { type: "fin"; id: string }

/** 묶음 카드를 가르면 글마다 한 장. 같은 글의 조각은 한 장에 남는다 */
export function reviewCards(sheet: TodaySheet, p: Progress): ReviewDeckCard[] {
  const out: ReviewDeckCard[] = []
  for (const card of sheet.review) {
    if (!p.split[card.id] || card.messages.length < 2) {
      out.push({ type: "review", id: card.id, card, messages: card.messages })
      continue
    }
    for (const m of card.messages)
      out.push({ type: "review", id: `${card.id}:${m.messageId}`, card, messages: [m], pieceKeys: m.pieces.map((x) => x.key) })
  }
  return out
}

export function deckCards(sheet: TodaySheet, deck: Deck, p: Progress): Card[] {
  const cards: Card[] = deck === "brief" ? sheet.brief.map((t) => ({ type: "task", id: t.id, task: t })) : reviewCards(sheet, p)
  return [...cards, { type: "fin", id: `fin-${deck}` }]
}

export function handled(c: Card, p: Progress): boolean {
  if (c.type === "fin") return true
  if (p.later[c.id]) return true
  if (c.type === "task") return c.task.items.every((i) => !!p.answered[i.id])
  return !!p.picked[c.id]
}

/** 남은 장수 — 탭 · 입구 칸의 숫자 */
export function remaining(sheet: TodaySheet, deck: Deck, p: Progress): number {
  return deckCards(sheet, deck, p).filter((c) => c.type !== "fin" && !handled(c, p)).length
}

export function total(sheet: TodaySheet, deck: Deck, p: Progress): number {
  return deckCards(sheet, deck, p).length - 1
}

/** 「오늘 할 일」 마지막 장에서 대화 확인으로 이어 갈지 묻나 — 기본 흐름 「이어서 묻기」. 이어 갈 장수 */
export function offerReview(sheet: TodaySheet, p: Progress, done: { review: boolean }): number {
  return done.review ? 0 : remaining(sheet, "review", p)
}

/** 글 전체를 조각 표시(mark)와 나머지로 자른다. 위치(start · end)가 있으면 그것을, 없으면 글에서 찾는다. 못 찾거나 겹치면 건너뛴다 */
export function markSegments(full: string, pieces: Pick<ReviewPiece, "start" | "end" | "text">[]): { text: string; mark: boolean }[] {
  const spans: [number, number][] = []
  const free = (a: number, b: number) => a < b && a >= 0 && b <= full.length && !spans.some(([x, y]) => a < y && b > x)
  for (const pc of pieces) {
    if (pc.start != null && pc.end != null) {
      if (free(pc.start, pc.end)) spans.push([pc.start, pc.end])
      continue
    }
    if (!pc.text) continue
    let i = full.indexOf(pc.text)
    while (i !== -1 && !free(i, i + pc.text.length)) i = full.indexOf(pc.text, i + 1)
    if (i !== -1) spans.push([i, i + pc.text.length])
  }
  spans.sort((a, b) => a[0] - b[0])
  const out: { text: string; mark: boolean }[] = []
  let at = 0
  for (const [a, b] of spans) {
    if (a > at) out.push({ text: full.slice(at, a), mark: false })
    out.push({ text: full.slice(a, b), mark: true })
    at = b
  }
  if (at < full.length) out.push({ text: full.slice(at), mark: false })
  return out
}

/** 글 밖의 조각(첨부 「📎 파일이름」 처럼 위치가 없고 글에서 못 찾는 것) — 글 아래에 따로 보인다 */
export function loosePieces(m: ReviewMessage): ReviewPiece[] {
  return m.pieces.filter((pc) => (pc.start == null || pc.end == null) && !m.full.includes(pc.text))
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

/** 카드마다 정해진 섞기 — 다시 그려도 순서가 그대로다. 서버가 준 순서(AI 순위일 수 있다)는 버린다 */
export function shuffledCandidates(cardId: string, cands: ReviewCandidate[]): ReviewCandidate[] {
  let seed = hash(cardId) || 1
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const a = [...cands].sort((x, y) => (x.taskId < y.taskId ? -1 : 1))
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** 받침 있으면 「으로」, 없거나 ㄹ 받침이면 「로」 — 정할 것을 보낼 때 「○○로 하겠습니다」 */
export function withRo(word: string): string {
  const c = word.trim().at(-1) ?? ""
  const code = c.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return `${word}(으)로`
  const jong = code % 28
  return jong === 0 || jong === 8 ? `${word}로` : `${word}으로`
}

/** 정할 것을 보낼 말 */
export function decideText(picked: string[]): string {
  return `${withRo(picked.join(", "))} 하겠습니다`
}

/** 오늘 · 어제 · 12월 3일 — 후보 업무의 마지막 대화 */
export function shortDay(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(now) - start(d)) / 86_400_000)
  if (diff === 0) return "오늘"
  if (diff === 1) return "어제"
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

/** 마감 표식 — 남은 날(서울 달력 기준이 아니라 이 기기 날짜 기준) */
export function dueLabel(iso: string, now = new Date()): string {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((start(new Date(iso)) - start(now)) / 86_400_000)
  if (diff < 0) return `마감 ${-diff}일 지남`
  if (diff === 0) return "오늘 마감"
  return `마감 ${diff}일 남음`
}

/** 대화 보기 API 의 글을 방 화면 말풍선(MessageList)이 받는 모양으로. 답장 인용은 id 만 오므로 같은 쪽 안에서 찾아 붙인다 */
export function toListMessages(page: ConversationPage["messages"]) {
  const byId = new Map(page.map((m) => [m.id, m]))
  return page.map((m) => {
    const r = m.replyTo ? byId.get(m.replyTo) : null
    return {
      id: m.id,
      content: m.text,
      createdAt: m.at,
      isTaskInstruction: false,
      author: m.author,
      files: m.files.map((f) => ({ id: f.id, name: f.name, path: `/api/files/${f.id}/raw`, mimeType: f.mime ?? "application/octet-stream", size: 0 })),
      replyTo: r ? { id: r.id, authorName: r.author.name, content: r.text.slice(0, 80) } : null,
    }
  })
}
