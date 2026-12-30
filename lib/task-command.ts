// ＋ 메뉴 「업무 지시」 폼(components/chat/task-form-sheet.tsx) → `/업무 …` 한 줄.
// 폼은 업무를 직접 만들지 않는다. 이 글을 입력창에서 보낸 것과 똑같이 보내, 채팅의 /업무 길(chat-panel → 업무 등록 창
// TaskCmdModalV2 → POST /api/tasks)을 그대로 탄다. 그래서 폼으로 만든 것과 `/업무 …` 를 직접 쓴 것의 결과가 같다.
// 글은 /업무 해석(components/chat/slash-command-parser.ts parseSlashTask)이 읽는 모양으로 쓴다:
//   /업무 @담당 [@담당2 …] <마감>까지 [(매주 반복 7회)] <할 일> [결과물: …] [거래처: …] [#관련업무]
// - 담당: parseSlashTask 는 첫 @ 를 담당으로 읽는다. 둘째부터는 글에 남아 AI 자동완성(ownerHints)이 읽는다 — 직접 쓸 때와 같다
// - 마감: 낱말(오늘 · 내일 · 이번 주 · 다음 주 · 이번 달) 또는 YYYY-MM-DD. 할 일 앞에 둬서 할 일 속 「내일」 보다 먼저 읽히게 한다
// - #관련업무: 채팅에서 업무를 가리키는 # 그대로. parseSlashTask 는 첫 # 를 프로젝트 이름으로 읽는다(맞는 프로젝트가 없으면 비운다)

export const DEADLINE_WORDS = ["오늘", "내일", "이번 주", "다음 주", "이번 달"] as const
export type DeadlineWord = (typeof DEADLINE_WORDS)[number]
export type TaskDeadline = { word: DeadlineWord } | { date: string } | null

export interface TaskCommandInput {
  /** 무엇을 — 꼭 있어야 한다 */
  what: string
  /** 누구에게 — 사람 이름(정식 이름). 한 명 이상 */
  owners: string[]
  deadline: TaskDeadline
  /** 결과물 · 거래처 — 비우면 쓰지 않는다 */
  result?: string
  client?: string
  /** 관련 업무 슬러그 — #슬러그 로 붙는다 */
  relatedSlug?: string | null
  /** 반복 — 「매주 반복 7회」 처럼 사람이 읽는 말. 값은 이 글이 아니라 TaskPlan(lib/task-series.ts)으로 넘어간다 */
  repeat?: string | null
}

const one = (s: string) => s.replace(/\s+/g, " ").trim()
/** @이름 — /업무 해석은 @ 뒤 글자 · 숫자 · _ 만 읽는다. 이름의 띄어쓰기는 붙인다 */
const mention = (name: string) => `@${name.replace(/[^A-Za-z0-9가-힣_]/g, "")}`

export function deadlineToken(d: TaskDeadline): string | null {
  if (!d) return null
  if ("word" in d) return `${d.word}까지`
  return /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? `${d.date}까지` : null
}

export function composeTaskCommand(input: TaskCommandInput): string {
  const parts = ["/업무", ...input.owners.map(mention).filter((m) => m.length > 1)]
  const due = deadlineToken(input.deadline)
  if (due) parts.push(due)
  if (input.repeat) parts.push(`(${input.repeat})`)
  parts.push(one(input.what))
  if (input.result && one(input.result)) parts.push(`결과물: ${one(input.result)}`)
  if (input.client && one(input.client)) parts.push(`거래처: ${one(input.client)}`)
  if (input.relatedSlug) parts.push(`#${input.relatedSlug}`)
  return parts.join(" ")
}

/** 입력창에 쓰던 글을 「무엇을」 의 처음 값으로 — 앞의 /업무 는 뗀다 */
export function whatFromDraft(content: string): string {
  return content.trim().replace(/^\/업무(\s+|$)/, "").trim()
}
