// 메시지 분류 새 흐름의 규칙 — 순수(prisma · 모델 호출 없음). 진입 · DB 는 route.ts.
// 설계: ~/work/omnis-reports/message-routing-flow-261215.md §1 · §2, 실험: 같은 날 routing-261215(exp.py · v2.py).
//
// 흐름: 조각 나누기(Gemini, 원문 그대로) → 조각마다 Jev 두 문항(업무 · 지식, 둘 다 N 이면 잡담) →
//       업무 조각은 Jev 업무 고르기(임베딩 후보 5 + 새 업무 N + 업무 아님 X) · 지식 조각은 Jev 유형 고르기.
// 고르기는 모두 Jev(생성형은 없는 값을 지어낼 수 있다). Gemini 는 나누기에만 쓰고, 나눈 결과는 코드가 원문과 대조한다.

import { dateLine } from "./route-date"

export type RouteMode = "off" | "dry" | "on"

/** OMNIS_ROUTE — off(기본) · dry(기록만) · on(연결 · 제안). 모르는 값은 off */
export function routeMode(v: string | undefined): RouteMode {
  const s = (v ?? "").trim().toLowerCase()
  return s === "dry" || s === "on" ? s : "off"
}

/** OMNIS_ROUTE_SPLIT — on 일 때만 Gemini 로 나눈다 */
export const routeSplitOn = (v: string | undefined) => (v ?? "").trim().toLowerCase() === "on"

export type RouteStateMode = "off" | "line" | "open" | "both"

/**
 * OMNIS_ROUTE_STATE — 업무 후보 설명에 「마지막 대화 상태」 한 줄(line) · 이 글쓴이에게 열린 질문이 있는 업무를 후보에 넣기(open) · 둘 다(both).
 * 라벨 비교(2026-12-15 한유림 건 계기) 전에는 off — 12/3 Jev 고르기와 같다
 */
export function routeStateMode(v: string | undefined): RouteStateMode {
  const s = (v ?? "").trim().toLowerCase()
  return s === "line" || s === "open" || s === "both" ? s : "off"
}
export const stateLineOn = (m: RouteStateMode) => m === "line" || m === "both"
export const openForceOn = (m: RouteStateMode) => m === "open" || m === "both"

export const ROUTE = {
  /** 임베딩 상위 몇 개를 Jev 에 보이나 — 12/3 실험 후보 5(재현율 93.3%) */
  top: 5,
  /** 열린 질문 업무를 몇 개까지 더 넣나 */
  openExtra: 2,
  /** 이 글쓴이를 부른 질문 · 요청 중 답이 없는 것의 업무 — 같은 방 · openDays 안, 최근 것부터 몇 개를 후보에 반드시 넣나(label-20: 정답 업무가 후보 밖 3/3, 12/16) */
  askedExtra: 2,
  /** 같은 방에서 최근 글이 있던 업무를 몇 개 더 넣나 — roomDays 안 마지막 roomLook 개 글의 업무, 최근 것부터 */
  roomExtra: 2,
  roomLook: 8,
  roomDays: 2,
  /** 고른 쪽 확률이 이 이상이면 on 에서 연결한다. 아래면 묻기(설계 §3, 12/3 처리분 오류 0.9%) */
  linkAt: 0.9,
  /** 후보 업무 — 열려 있거나 이만큼 안에 글이 있는 업무 */
  candidateDays: 30,
  /** 같은 방 직전 글 */
  contextPrev: 3,
  /** 업무 설명에 넣는 최근 글 수 · 글마다 앞 글자 수 */
  recent: 5,
  recentChars: 120,
  /** 열린 질문으로 보는 기간 */
  openDays: 7,
  /** 업무 상태 한 줄을 만들 때 보는 마지막 글 수 */
  stateLook: 5,
  /**
   * 새 업무 제안 줄이기(12/17) — 새 업무로 가기 전에 질의와 가장 가까운 것의 코사인 유사도를 본다.
   * 같은 사람 · 같은 날(KST) 제안이 sameDayAt 이상이면 그 제안에 합치고, 실제 업무가 dupTaskAt · 다른 제안이 dupProposalAt 이상이면 묻기로 돌린다.
   * 값은 434글 시뮬레이션(12/17) 점수 분포와 구간별 짝을 읽어 정했다(date-and-proposals.md 4절). 0.74~0.77 은 다른 일인 짝이 대부분이었다.
   * 업무 쪽은 묻기라 틀려도 사람이 고르므로 낮게, 제안끼리(같은 사람 · 같은 날 글쓴이 · 날짜 줄이 점수를 올린다)는 높게
   */
  sameDayAt: 0.8,
  dupTaskAt: 0.775,
  dupProposalAt: 0.8,
  /** 받아들이지 않은 제안을 몇 일 동안 비교 대상으로 두나 */
  proposalDays: 7,
} as const

// ─── 0) 조각 나누기 ───

/** 나눌지 — 80자 이상 · 문장 끝 둘 이상 · 목록 두 줄 이상 · 줄바꿈 둘 이상(실험 규칙 그대로, 368건 중 35%) */
export function needsSplit(text: string): boolean {
  const s = text.trim()
  const ends = (s.match(/(?:[.!?。~]+|(?:다|요|죠|네|음|함)\.?)(?=\s|$)/g) ?? []).length
  const list = (s.match(/^\s*(?:[-*•·]|\d+[.)])\s/gm) ?? []).length
  const lines = (s.match(/\n/g) ?? []).length
  return s.length >= 80 || ends >= 2 || list >= 2 || lines >= 2
}

/** 카톡 이식의 자리표시(사진 · 동영상 · 파일 · 이모티콘만) — 본문이 없는 글로 본다. 첨부는 describeMedia 가 조각으로 더한다 */
const PLACEHOLDER = /^(?:photo|video|사진|동영상|이모티콘|emoticon|file:.*|파일:.*|삭제된 메시지입니다\.?|the message has been deleted\.?)$/i
export const bodyOf = (content: string) => {
  const c = content.trim()
  return c.startsWith("__") || PLACEHOLDER.test(c) ? "" : c
}

/** 실험에 쓴 문구 그대로 */
export function splitPrompt(text: string): string {
  return `아래 「글」 을 뜻 단위 조각으로 나눠라.
규칙
1. 원문을 잘라서 옮기기만 한다. 글자 · 띄어쓰기 · 문장부호 · 줄바꿈을 하나도 바꾸거나 더하거나 빼지 않는다. 고쳐 쓰기 · 요약 · 번역 금지.
2. 주제나 할 일이 하나면 조각 하나로 둔다. 서로 다른 일(다른 업무 · 다른 사실 · 잡담)이 섞였을 때만 나눈다.
3. 끊으면 뜻이 깨지는 문장(앞 말을 가리키는 말, 이어지는 조건 · 이유, 목록의 머리와 항목)은 한 조각으로 둔다.
4. 답은 JSON 문자열 배열 하나만. 다른 말은 쓰지 않는다.

글:
<<<
${text}
>>>`
}

export interface Piece {
  /** 원문 위치(본문 조각). 미디어 조각은 null */
  start: number | null
  end: number | null
  text: string
  /** body: 글 본문 · media: 첨부 설명(describeMedia) */
  from: "body" | "media"
  mediaKind?: string
}

export interface SplitOut {
  pieces: Piece[]
  /** 모든 조각이 원문의 부분 문자열인가(아니면 글 전체 한 조각으로 되돌렸다) */
  verbatim: boolean
  /** 조각을 다 빼면 글자 · 숫자가 남지 않는가 — 빠뜨린 글이 없나 */
  covers: boolean
}

const whole = (text: string): Piece[] => [{ start: 0, end: text.length, text, from: "body" }]

/**
 * Gemini 답 → 원문 위치. 하나라도 원문에 없거나 JSON 이 아니면 글 전체 한 조각.
 * 같은 글귀가 두 번 나오면 앞 조각 뒤에서부터 찾는다(순서대로 잘랐다고 본다)
 */
export function parseSplit(raw: string, text: string): SplitOut {
  let arr: unknown
  try {
    arr = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))
  } catch {
    return { pieces: whole(text), verbatim: false, covers: true }
  }
  if (!Array.isArray(arr) || arr.length === 0 || !arr.every((x) => typeof x === "string" && x.trim())) return { pieces: whole(text), verbatim: false, covers: true }
  const pieces: Piece[] = []
  let from = 0
  for (const x of arr as string[]) {
    const t = x.trim()
    let at = text.indexOf(t, from)
    if (at < 0) at = text.indexOf(t)
    if (at < 0) return { pieces: whole(text), verbatim: false, covers: true }
    pieces.push({ start: at, end: at + t.length, text: t, from: "body" })
    from = at + t.length
  }
  const mask = [...text].map(() => false)
  for (const p of pieces) for (let i = p.start!; i < p.end!; i++) mask[i] = true
  const rest = [...text].filter((_, i) => !mask[i]).join("")
  return { pieces, verbatim: true, covers: !/[0-9A-Za-z가-힣]/.test(rest) }
}

/** 첨부 설명(미디어 단계 describeMedia)은 나누지 않고 조각 하나씩 덧붙인다 — 원문 위치가 없다 */
export const mediaPieces = (media: readonly { text: string; kind: string }[]): Piece[] =>
  media.filter((m) => m.text.trim()).map((m) => ({ start: null, end: null, text: m.text.trim().slice(0, 600), from: "media" as const, mediaKind: m.kind }))

// ─── 1) Jev 두 문항 — 업무 · 지식 (둘 다 N 이면 잡담) ───

export interface JevAsk {
  instructions: string
  criteria: Record<string, string>
}

/** 실험(exp.py) 문구 그대로. 선택지 키는 Y · N — 숫자 "0" 은 JS 객체에서 맨 앞으로 정렬되는 함정이 있다(#373) */
export const WORK_Q: JevAsk = {
  instructions:
    "The state holds one piece of a message from a Korean company's internal team chat ('piece'), the earlier messages in the same room ('context'), when it was posted with relative day words resolved to dates ('date', Korea time) and, if the message was split, the rest of the same message ('same_message'). Judge only the piece; use the rest as context. Pick exactly one option.",
  criteria: {
    Y: "Yes: the piece is about the company's work — a task, request, report, schedule, document, customer, product, experiment, application, payment or other job matter. A short reply or confirmation counts if, read with the context, it is about such work.",
    N: "No: small talk, greetings, thanks, congratulations, meals, commuting, jokes, emoji-like reactions or personal matters, with no work content.",
  },
}

export const KNOW_Q: JevAsk = {
  instructions: "Same state. Does the piece state a durable company fact worth recording for later reference (not just day-to-day chatter)? Pick exactly one option.",
  criteria: {
    Y: "Yes: it states a concrete fact to keep — a date or result of an event, contract, deal, order, payment, certification, award, patent or trademark step, government project selection, a customer or partner detail, or a decision with a number or date.",
    N: "No: progress chatter, questions, requests, plans without a settled fact, acknowledgements or small talk.",
  },
}

export interface Line {
  author: string
  content: string
}
const lineOf = (m: Line, max = 300) => `${m.author}: ${m.content.replace(/\s+/g, " ").slice(0, max)}`

/** 조각 판정 state — context(같은 방 직전 글) · piece · same_message(나눈 경우 같은 글의 다른 조각) */
export function pieceState(author: string, pieces: readonly Piece[], k: number, context: readonly Line[], at?: Date): Record<string, string> {
  const st: Record<string, string> = {
    // 글 시각(KST) · 조각 안 상대 날짜를 푼 것 — 「내일 저녁」 이 어느 날인지(저녁 사례 9-3, 12/17)
    ...(at ? { date: dateLine(at, pieces[k].text) } : {}), context: context.length ? context.map((m) => lineOf(m, 150)).join("\n") : "(없음)", piece: `${author}: ${pieces[k].from === "media" ? `[첨부 ${pieces[k].mediaKind ?? ""}] ` : ""}${pieces[k].text}` }
  if (pieces.length > 1) st.same_message = pieces.filter((_, j) => j !== k).map((p) => p.text.replace(/\s+/g, " ").slice(0, 200)).join(" / ")
  return st
}

export type PieceClass = "work" | "knowledge" | "both" | "chat"
export const classOf = (work: string | null, know: string | null): PieceClass =>
  work === "Y" && know === "Y" ? "both" : work === "Y" ? "work" : know === "Y" ? "knowledge" : "chat"

// ─── 2-1) 업무 고르기 ───

/** 후보 검색 질의 — 12/3 실험(rank.json) 모양(직전 글 3개 + 이 조각) 앞에 글 시각 · 풀어 쓴 상대 날짜 한 줄 */
export function retrieveQuery(author: string, piece: string, context: readonly Line[], at: Date): string {
  return [`(글 시각) ${dateLine(at, piece)}`, ...context.map((m) => `(앞 글) ${m.author}: ${m.content.slice(0, 150)}`), `(이 글) ${author}: ${piece.slice(0, 400)}`].join("\n")
}

export interface TaskCard {
  id: string
  name: string
  status: string
  instructor: string | null
  assignees: string[]
  /** 그 글 시점 이전의 이 업무 글(오래된 것부터) */
  recent: { authorId: string; author: string; content: string; at: Date; mentions?: string[] }[]
  /** 상태 한 줄(스위치 line · both) */
  state?: string | null
}

const STATUS_KO: Record<string, string> = { TODO: "할 일", IN_PROGRESS: "진행", REVIEW: "검토", DONE: "완료", HOLD: "보류" }

/** 후보 설명 — 12/3 실험의 업무 스냅숏 모양(이름 · 상태 · 지시 · 담당 + 최근 글 5개 앞 120자) */
export function taskText(t: TaskCard): string {
  const lines = [`업무: ${t.name}`, `상태: ${STATUS_KO[t.status] ?? t.status} · 지시: ${t.instructor ?? "-"} · 담당: ${t.assignees.join(",") || "-"}`]
  if (t.state) lines.push(`마지막 대화: ${t.state}`)
  for (const m of t.recent.slice(-ROUTE.recent)) lines.push(`- ${m.author}: ${m.content.replace(/\s+/g, " ").slice(0, ROUTE.recentChars)}`)
  return lines.join("\n")
}

export const PICK_INSTRUCTIONS =
  "The state holds one piece of a message from a Korean company's internal team chat that is about work ('piece'), with earlier messages in the same room ('context') and when it was posted with relative day words resolved to dates ('date', Korea time). Decide which candidate work task the piece is about. Choose N only if the piece is about work that none of the candidates covers (a new task); choose X if, read with the context, the piece is not about work after all."
export const NEW_TASK = "A new task: the piece is about work, but none of the candidate tasks covers it."
export const NOT_WORK = "Not about work: small talk, greetings, thanks, meals, commuting or personal matters."

/** 글 id 로 정한 섞기 — 같은 글은 늘 같은 순서(위치 쏠림을 줄인다. 12/3 순서 뒤집기 일치 95.7%) */
export function seededOrder<T>(xs: readonly T[], seed: string): T[] {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0
    const j = h % (i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** 업무 고르기 문항 — 후보는 criteria 에(12/3: state 에 둔 쪽보다 +4.9%p). N · X 는 맨 뒤 */
export function pickAsk(cards: readonly TaskCard[], seed: string): { ask: JevAsk; order: string[] } {
  const shown = seededOrder(cards, seed)
  const criteria: Record<string, string> = {}
  shown.forEach((t, i) => (criteria[String(i + 1)] = taskText(t)))
  criteria.N = NEW_TASK
  criteria.X = NOT_WORK
  return { ask: { instructions: PICK_INSTRUCTIONS, criteria }, order: shown.map((t) => t.id) }
}

export type Pick = { kind: "task"; taskId: string } | { kind: "new" } | { kind: "none" }

export function parsePick(choice: string, order: readonly string[]): Pick | null {
  if (choice === "N") return { kind: "new" }
  if (choice === "X") return { kind: "none" }
  const n = Number(choice)
  return Number.isInteger(n) && n >= 1 && n <= order.length ? { kind: "task", taskId: order[n - 1] } : null
}

/** 판정 → 행동(설계 §3). on 이어도 확률이 문턱 아래면 묻기 */
export type TaskAction = "link" | "ask" | "propose_task" | "join_proposal" | "none"
export function taskAction(pick: Pick | null, p: number | null): TaskAction {
  if (!pick || pick.kind === "none") return "none"
  if (pick.kind === "new") return "propose_task"
  return (p ?? 0) >= ROUTE.linkAt ? "link" : "ask"
}

// ─── 새 업무 제안 줄이기 (12/17) ───

/** 새 업무로 가기 전 가장 가까운 것 — task(실제 업무) · proposal(다른 사람이나 다른 날의 받아들이지 않은 제안) · same(같은 사람 · 같은 날 제안) */
export interface DupHit {
  kind: "task" | "proposal" | "same"
  id: string
  score: number
}
export interface DupNear {
  task: DupHit | null
  proposal: DupHit | null
  same: DupHit | null
}
export interface DupAt {
  sameDayAt: number
  dupTaskAt: number
  dupProposalAt: number
}

/**
 * 가장 가까운 셋을 고른다 — 실제 업무 점수(임베딩 상위, 제안 id 는 뺀 것)와 제안마다 점수. 같은 날은 KST 날짜로 본다
 */
export function nearest(
  tasks: readonly { taskId: string; score: number }[],
  proposals: readonly { ref: string; authorId: string; day: string; score: number }[],
  me: { authorId: string; day: string },
): DupNear {
  const top = <T extends { score: number }>(xs: readonly T[]) => xs.reduce<T | null>((a, b) => (!a || b.score > a.score ? b : a), null)
  const t = top(tasks)
  const same = top(proposals.filter((p) => p.authorId === me.authorId && p.day === me.day))
  const other = top(proposals.filter((p) => !(p.authorId === me.authorId && p.day === me.day)))
  return {
    task: t ? { kind: "task", id: t.taskId, score: t.score } : null,
    proposal: other ? { kind: "proposal", id: other.ref, score: other.score } : null,
    same: same ? { kind: "same", id: same.ref, score: same.score } : null,
  }
}

/** 새 업무 대신 무엇으로 — 같은 날 제안에 합치기가 먼저, 그다음 실제 업무 · 다른 제안 중 문턱을 넘은 더 가까운 쪽으로 묻기. 없으면 null(새 업무 제안 그대로) */
export function dedupNew(near: DupNear, at: DupAt = ROUTE): { action: "join_proposal" | "ask"; hit: DupHit } | null {
  if (near.same && near.same.score >= at.sameDayAt) return { action: "join_proposal", hit: near.same }
  const over = [near.task && near.task.score >= at.dupTaskAt ? near.task : null, near.proposal && near.proposal.score >= at.dupProposalAt ? near.proposal : null].filter((x): x is DupHit => !!x)
  if (!over.length) return null
  return { action: "ask", hit: over.reduce((a, b) => (b.score > a.score ? b : a)) }
}

/** 받아들이지 않은 제안의 색인 문서 — 가상 업무와 같은 꼴(이름 「(새 업무 제안) 앞 40자」 · 할 일 · 첫 글 300자) */
export function proposalDoc(author: string, text: string): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return `[업무] (새 업무 제안) ${flat.slice(0, 40)}\n상태: 할 일\n첫 글: ${author}: ${flat.slice(0, 300)}`
}

// ─── 업무 상태 한 줄 · 열린 질문 (규칙만, 생성형 요약 없음) ───

export interface Person {
  id: string
  name: string
  /** 직함(StaffProfile.position · User.position) — 「대표님」 처럼 부르는 말을 만든다 */
  titles: string[]
}

/** 부르는 말 → 사람. 이름 · 이름 두 자 + 님/씨, 한 사람만 가진 직함 + 님. 여럿이 가진 직함(팀장 …)은 쓰지 않는다 */
export function addressBook(people: readonly Person[]): { re: RegExp; id: string }[] {
  const titleCount = new Map<string, number>()
  for (const p of people) for (const t of new Set(p.titles)) titleCount.set(t, (titleCount.get(t) ?? 0) + 1)
  const out: { re: RegExp; id: string }[] = []
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  for (const p of people) {
    const forms = [esc(p.name)]
    if (p.name.length === 3) forms.push(`${esc(p.name.slice(1))}\\s?(?:님|씨)`)
    for (const t of new Set(p.titles)) if (titleCount.get(t) === 1 && t.length >= 2) forms.push(`(?:${esc(p.name[0])}\\s?)?${esc(t)}님`)
    // 앞에 다른 한글이 붙으면(「OO대표님」) 바깥 사람이다
    out.push({ re: new RegExp(`(?<![가-힣])(?:${forms.join("|")})`), id: p.id })
  }
  return out
}

/** 이 글이 부른 사람 — 멘션 + 부르는 말. 쓴 사람은 뺀다 */
export function addressees(m: { authorId: string; content: string; mentions?: readonly string[] }, book: ReturnType<typeof addressBook>): string[] {
  const out = new Set(m.mentions ?? [])
  for (const b of book) if (b.re.test(m.content)) out.add(b.id)
  out.delete(m.authorId)
  return [...out]
}

const ASK_RE = /[?？]|(?:까요|나요|가요|인가요|인지요|ㄹ까|건지|어떻게|언제|어디|괜찮으신가요|될까요|여쭤|여쭙)/
const REQUEST_RE = /(?:주세요|주시겠|주실\s?수|주시면|부탁|바랍니다|해\s?주시|봐\s?주|확인\s?부탁|알려)/
const DONE_RE = /(?:완료|마쳤|끝났|보냈습니다|제출했|올렸습니다|드렸습니다|처리했|했습니다)/

export type Act = "질문" | "요청" | "완료" | "보고"
export function actOf(content: string): Act {
  if (ASK_RE.test(content)) return "질문"
  if (REQUEST_RE.test(content)) return "요청"
  if (DONE_RE.test(content)) return "완료"
  return "보고"
}

const kstMd = (d: Date) => {
  const k = new Date(d.getTime() + 9 * 3600_000)
  return `${k.getUTCMonth() + 1}/${k.getUTCDate()}`
}
const ago = (ms: number) => (ms < 3600_000 ? `${Math.max(1, Math.round(ms / 60_000))}분 전` : ms < 2 * 86_400_000 ? `${Math.round(ms / 3600_000)}시간 전` : `${Math.round(ms / 86_400_000)}일 전`)

/**
 * 업무의 마지막 대화 상태 한 줄 — 「12/14 정우창→허채정 질문, 답 없음 · 20시간 전」.
 * 마지막 글 몇 개 중 가장 최근 질문 · 요청을 찾아 그 상대가 뒤에 썼는지 본다. 없으면 마지막 글의 종류만
 */
export function stateLine(recent: TaskCard["recent"], at: Date, people: readonly Person[], book: ReturnType<typeof addressBook>): string | null {
  const look = recent.filter((m) => m.at < at).slice(-ROUTE.stateLook)
  if (!look.length) return null
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "?"
  const last = look[look.length - 1]
  for (let i = look.length - 1; i >= 0; i--) {
    const m = look[i]
    const act = actOf(m.content)
    if (act !== "질문" && act !== "요청") continue
    const to = addressees(m, book)
    if (!to.length) continue
    const replied = look.slice(i + 1).some((x) => to.includes(x.authorId))
    return `${kstMd(m.at)} ${m.author}→${to.map(nameOf).join(",")} ${act}, ${replied ? "답 옴" : "답 없음"} · ${ago(at.getTime() - last.at.getTime())}`
  }
  return `${kstMd(last.at)} ${last.author} ${actOf(last.content)} · ${ago(at.getTime() - last.at.getTime())}`
}

export interface AskedMsg {
  id: string
  taskId: string | null
  authorId: string
  content: string
  at: Date
  mentions?: readonly string[]
}

/**
 * 이 글쓴이를 부른 질문 · 요청 가운데 아직 답이 없는 것의 업무 — 최근 질문부터, 업무마다 한 번.
 * qs: 같은 방 그 시점 전 글(어느 순서든). mine: 같은 기간 글쓴이가 쓴 글(업무 · 답장 대상).
 * 답: 질문 뒤 그 시점 전에 글쓴이가 그 업무에 썼거나 그 질문에 답장했으면.
 * 짧은 대꾸(「오후에 전화하겠다고 해주세요」)는 임베딩으로 앞 대화에 끌려가기 쉬워, 기다리는 질문을 후보에 따로 세운다(12/16 0ef23e5b)
 */
export function askedTasks(author: string, qs: readonly AskedMsg[], mine: readonly { taskId: string | null; replyToId: string | null; at: Date }[], at: Date, book: ReturnType<typeof addressBook>): string[] {
  const from = at.getTime() - ROUTE.openDays * 86_400_000
  const out: string[] = []
  for (const q of [...qs].sort((a, b) => b.at.getTime() - a.at.getTime())) {
    if (!q.taskId || q.authorId === author || q.at >= at || q.at.getTime() < from || out.includes(q.taskId)) continue
    const act = actOf(q.content)
    if (act !== "질문" && act !== "요청") continue
    if (!addressees(q, book).includes(author)) continue
    if (mine.some((m) => m.at > q.at && m.at < at && (m.taskId === q.taskId || m.replyToId === q.id))) continue
    out.push(q.taskId)
  }
  return out
}

export type CandidateVia = "asked" | "room" | "open"
export interface Candidate {
  taskId: string
  score: number | null
  via?: CandidateVia
  /** 지난 기록과 같은 뜻 — via open */
  open?: boolean
}

/** 후보 합치기 — 임베딩 상위 다음에 기다리는 질문 · 방 최근 업무 · 열린 질문을 겹치지 않게, 후보 풀 안 것만 */
export function mergeCandidates(ranked: readonly { taskId: string; score: number }[], extra: { via: CandidateVia; ids: readonly string[]; max: number }[], pool: readonly string[]): Candidate[] {
  const out: Candidate[] = ranked.map((r) => ({ taskId: r.taskId, score: r.score }))
  const inPool = new Set(pool)
  for (const e of extra) {
    let n = 0
    for (const id of e.ids) {
      if (n >= e.max) break
      if (!inPool.has(id) || out.some((c) => c.taskId === id)) continue
      out.push({ taskId: id, score: null, via: e.via, ...(e.via === "open" ? { open: true } : {}) })
      n++
    }
  }
  return out
}

/** 이 글쓴이에게 답을 기다리는 질문 · 요청이 있나 — 기간 안이고, 그 뒤 이 업무에 글쓴이가 쓰지 않았으면 */
export function openQuestionFor(authorId: string, recent: TaskCard["recent"], at: Date, book: ReturnType<typeof addressBook>): boolean {
  const from = at.getTime() - ROUTE.openDays * 86_400_000
  const look = recent.filter((m) => m.at < at)
  for (let i = look.length - 1; i >= 0; i--) {
    const m = look[i]
    if (m.authorId === authorId) return false
    if (m.at.getTime() < from) return false
    const act = actOf(m.content)
    if ((act === "질문" || act === "요청") && addressees(m, book).includes(authorId)) return true
  }
  return false
}

// ─── 2-2) 지식 — 유형 고르기 ───

export const KIND_INSTRUCTIONS =
  "The piece states a company fact worth recording. Which kind of company record does it belong to? Pick exactly one option; pick X if none fits. " +
  "A notice that the company applied for, was selected for, or was rejected from a support program is a record (company history) event — grant_decision is only for running a project after selection (agreement, reports, budget, settlement)."
export const KIND_NONE = "None of these kinds — keep it as a knowledge card."

/** 선택지 키는 유형 키, 기준 문구는 유형 정의(label · llmDescription) */
export function kindAsk(types: readonly { key: string; label: string; llmDescription?: string }[]): JevAsk {
  const criteria: Record<string, string> = {}
  for (const t of types) if (t.key !== "card") criteria[t.key] = `${t.label} — ${(t.llmDescription ?? "").replace(/\s+/g, " ").slice(0, 300)}`
  criteria.X = KIND_NONE
  return { instructions: KIND_INSTRUCTIONS, criteria }
}

// ─── 실행 기록 ───

export interface PieceLog {
  from: Piece["from"]
  start: number | null
  end: number | null
  class: PieceClass | "error"
  pWork?: number
  pKnow?: number
  task?: {
    candidates: Candidate[]
    choice: string | null
    taskId: string | null
    p: number | null
    action: TaskAction
    /** 상태 한 줄을 넣었나 */
    state: boolean
    /** 새 업무로 가기 전 가장 가까운 것(실제 업무 · 다른 제안 · 같은 날 제안)과, 그래서 바꾼 행동의 근거 */
    near?: DupNear
    dup?: DupHit
  }
  kind?: { choice: string | null; p: number | null; outcome?: string }
  error?: string
}

/** 실행 기록 제목 — 설계 §3 「글 분류 dry · 조각 n · 업무 a · 지식 k · ○원」 */
export function routeTitle(mode: RouteMode, pieces: readonly PieceLog[], krw: number): string {
  const work = pieces.filter((p) => p.class === "work" || p.class === "both").length
  const know = pieces.filter((p) => p.class === "knowledge" || p.class === "both").length
  return `글 분류 ${mode} · 조각 ${pieces.length} · 업무 ${work} · 지식 ${know} · ${krw.toFixed(2)}원`
}
