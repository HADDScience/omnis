// 옴니스 1:1 방의 이전 글 → 모델에 넣을 대화 문맥. 순수 함수(prisma 없음) — 시험: lib/omnis-history.test.ts
//
// 길이 상한을 두는 이유: 방이 길어질수록 질문마다 앞의 대화 전부를 다시 보내 입력 토큰이 늘어난다.
// 그래도 글 수로는 자르지 않는다(2026-12-09 — 강의 내용을 짧은 글 29개로 나눠 보내고 「한꺼번에 워드로」 했더니
// 옛 상한 「최근 20개 글」 에 걸려 앞 강의가 빠졌다. 그때 글자 수는 다 합쳐 8천 자였다).
//
// 예산을 넘으면 버리는 순서 — 사람이 쓴 글이 마지막이다.
//   1) 오래된 옴니스 답을 앞부분만 남기고 줄인다
//   2) 그래도 넘으면 오래된 옴니스 답부터 뺀다
//   3) 그래도 넘으면 오래된 사용자 글부터 뺀다
// 무엇을 뺐는지는 「문맥 안내」 로 모델에게 정확히 알린다 — 모델이 read_conversation 도구로 원문을 다시 읽는다.

export interface OmnisTurn {
  role: "user" | "model"
  text: string
}

export interface HistoryMessage {
  /** 옴니스가 쓴 글이면 true */
  fromOmnis: boolean
  content: string
  /** 쓴 시각 — 빠진 범위를 알릴 때 쓴다 */
  at?: Date
}

/** DB 에서 읽어 오는 앞 글 수 — 상한은 글자 예산이 정한다. 이만큼 다 찼으면 더 앞 글이 있다고 알린다 */
export const HISTORY_FETCH_MESSAGES = 300
/** 문맥 전체 글자 수 예산. 한국어 1글자 ≈ 1토큰 안팎 — 4만 자면 gpt-6.1-sol 입력 약 110원(캐시 없을 때), 앞부분이 그대로면 캐시로 1/20 */
export const HISTORY_MAX_CHARS = 40_000
/** 사용자 글 하나의 상한 — 붙여 넣은 원문(강의 · 회의 기록)을 통째로 남긴다 */
export const HISTORY_USER_MESSAGE_MAX_CHARS = 20_000
/** 옴니스 답 하나의 상한 */
export const HISTORY_ANSWER_MAX_CHARS = 3_000
/** 예산을 넘을 때 오래된 옴니스 답을 줄이는 길이 */
export const HISTORY_ANSWER_SHORT_CHARS = 300

const CLIPPED = "…(이하 생략)"
const SHORTENED = "…(옴니스 답 줄임)"

/** 답에 붙은 각주 [1] · [1, 3] — 그 번호는 그때의 검색 결과를 가리켜 이번 질문에서는 뜻이 없다 */
const CITATIONS = /\s?\[\d+(?:\s*[,，~–-]\s*\d+)*\]/g

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${CLIPPED}` : text
}

/** 서울 시각 「12/9 13:40」 — 모델이 read_conversation 의 from · to 로 그대로 쓴다 */
export function kstLabel(d: Date): string {
  const k = new Date(d.getTime() + 9 * 3600_000)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${k.getUTCFullYear()}-${p(k.getUTCMonth() + 1)}-${p(k.getUTCDate())} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`
}

export interface OmnisContext {
  /** user 로 시작해 model 로 끝나고 번갈아 온다 — 그 뒤에 이번 질문(user)이 붙는다 */
  turns: OmnisTurn[]
  /** 답을 받지 못한 채 끝에 남은 사용자 글 — 문맥에 「답하지 못함」 으로 닫아 둔다(빼면 사용자가 보낸 원문이 사라진다) */
  pending: string | null
  /** 문맥에서 빠지거나 줄어든 것이 있으면 모델에게 줄 안내. 없으면 null */
  note: string | null
  stats: {
    userMessages: number
    keptUserMessages: number
    droppedUserMessages: number
    droppedAnswers: number
    shortenedAnswers: number
    chars: number
  }
}

export interface ContextOptions {
  maxChars?: number
  /** DB 에서 읽은 글이 상한(HISTORY_FETCH_MESSAGES)만큼 찼다 — 그보다 앞 글이 더 있다 */
  hasOlder?: boolean
}

interface Item {
  role: "user" | "model"
  text: string
  at?: Date
  dropped?: boolean
}

/**
 * 오래된 것 → 최근 순으로 받은 이전 글을 모델 문맥으로 바꾼다.
 *  - 같은 쪽 글이 이어지면 한 턴으로 합친다
 *  - 답을 못 받은 끝의 사용자 글은 pending 으로 따로 돌려준다
 *  - 예산을 넘으면 옴니스 답 → 사용자 글 순으로 줄이고, 빠진 범위를 note 에 적는다
 */
export function buildOmnisContext(messages: HistoryMessage[], opts: ContextOptions = {}): OmnisContext {
  const maxChars = opts.maxChars ?? HISTORY_MAX_CHARS
  const items: Item[] = []
  for (const m of messages) {
    const raw = (m.fromOmnis ? m.content.replace(CITATIONS, "") : m.content).trim()
    if (!raw) continue
    items.push({
      role: m.fromOmnis ? "model" : "user",
      text: clip(raw, m.fromOmnis ? HISTORY_ANSWER_MAX_CHARS : HISTORY_USER_MESSAGE_MAX_CHARS),
      at: m.at,
    })
  }

  // 끝에 답 없이 남은 사용자 글
  const tail: Item[] = []
  while (items.length > 0 && items.at(-1)!.role === "user") tail.unshift(items.pop()!)
  // 맨 앞의 옴니스 글(먼저 말 건 안내 등)은 질문이 없어 뜻이 약하다 — 문맥은 user 로 시작한다
  while (items.length > 0 && items[0].role === "model") items.shift()

  const live = () => items.filter((i) => !i.dropped)
  const size = () => live().reduce((n, i) => n + i.text.length, 0) + tail.reduce((n, i) => n + i.text.length, 0)
  let total = size()
  let shortenedAnswers = 0
  let droppedAnswers = 0
  const droppedUsers: Item[] = []

  // 1) 오래된 옴니스 답부터 줄인다
  for (const it of items) {
    if (total <= maxChars) break
    if (it.role !== "model" || it.text.length <= HISTORY_ANSWER_SHORT_CHARS + SHORTENED.length) continue
    const short = `${it.text.slice(0, HISTORY_ANSWER_SHORT_CHARS)}${SHORTENED}`
    total -= it.text.length - short.length
    it.text = short
    shortenedAnswers++
  }
  // 2) 오래된 옴니스 답부터 뺀다
  for (const it of items) {
    if (total <= maxChars) break
    if (it.role !== "model") continue
    it.dropped = true
    total -= it.text.length
    droppedAnswers++
  }
  // 3) 오래된 사용자 글부터 뺀다
  for (const it of items) {
    if (total <= maxChars) break
    if (it.dropped) continue
    it.dropped = true
    total -= it.text.length
    droppedUsers.push(it)
  }
  // 끝에 남은 글까지 예산을 넘으면(사용자 글 하나가 수만 자) 오래된 것부터 뺀다 — 가장 최근 글은 남긴다
  while (total > maxChars && tail.length > 1) {
    const it = tail.shift()!
    total -= it.text.length
    droppedUsers.push(it)
  }

  const turns: OmnisTurn[] = []
  for (const it of live()) {
    const prev = turns.at(-1)
    if (prev && prev.role === it.role) prev.text = `${prev.text}\n\n${it.text}`
    else turns.push({ role: it.role, text: it.text })
  }
  while (turns.length > 0 && turns[0].role === "model") turns.shift()

  const userMessages = items.filter((i) => i.role === "user").length + tail.length
  const keptUserMessages = userMessages - droppedUsers.length
  const note = contextNote({ droppedUsers, droppedAnswers, shortenedAnswers, hasOlder: !!opts.hasOlder })
  return {
    turns,
    pending: tail.length ? tail.filter((t) => !droppedUsers.includes(t)).map((t) => t.text).join("\n\n") || null : null,
    note,
    stats: { userMessages, keptUserMessages, droppedUserMessages: droppedUsers.length, droppedAnswers, shortenedAnswers, chars: total },
  }
}

function contextNote(x: { droppedUsers: Item[]; droppedAnswers: number; shortenedAnswers: number; hasOlder: boolean }): string | null {
  const lines: string[] = []
  if (x.droppedUsers.length) {
    const times = x.droppedUsers.map((i) => i.at).filter((d): d is Date => !!d)
    const range = times.length ? ` (${kstLabel(times[0])} ~ ${kstLabel(times.at(-1)!)})` : ""
    lines.push(`- 사용자가 보낸 앞 글 ${x.droppedUsers.length}개${range}가 길이 예산 때문에 아래 문맥에서 빠졌습니다.`)
  }
  if (x.hasOlder) lines.push("- 아래 문맥보다 앞선 글이 이 대화방에 더 있습니다.")
  if (x.droppedAnswers) lines.push(`- 옴니스의 옛 답 ${x.droppedAnswers}개를 뺐습니다.`)
  if (x.shortenedAnswers) lines.push(`- 옴니스의 옛 답 ${x.shortenedAnswers}개는 앞부분만 남겼습니다(「옴니스 답 줄임」).`)
  if (!lines.length) return null
  const mustRead = x.droppedUsers.length > 0 || x.hasOlder
  return [
    "[대화 문맥 안내 — 시스템이 붙인 글입니다. 사용자가 쓴 글이 아닙니다]",
    ...lines,
    mustRead
      ? "앞 글 원문이 필요한 요청(정리 · 요약 · 문서로 만들기 등)이면 read_conversation 도구로 이 대화방의 원문을 읽은 뒤 답하세요. 사용자에게 다시 보내 달라고 하지 마세요."
      : "옛 답의 전문이 필요하면 read_conversation 도구(who=all)로 읽으세요.",
  ].join("\n")
}

/**
 * 질문 경로(Gemini · user/model 이 번갈아 와야 한다)용 — 턴만 돌려준다. 안내는 첫 user 턴 앞에 붙이고,
 * 답을 못 받은 끝의 사용자 글은 뺀다(질문 경로에는 원문을 다시 읽는 도구가 없어 이번 질문만 답한다)
 */
export function buildOmnisHistory(messages: HistoryMessage[], opts: ContextOptions = {}): OmnisTurn[] {
  const ctx = buildOmnisContext(messages, opts)
  const turns = ctx.turns.map((t) => ({ ...t }))
  if (ctx.note && turns[0]) turns[0].text = `${ctx.note.split("\n").slice(0, -1).join("\n")}\n\n${turns[0].text}`
  return turns
}
