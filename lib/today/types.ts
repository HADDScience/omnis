// 「오늘 할 일」 시트 API 모양 — 화면(omnis-chat-ui)과 맞춘 계약: ~/work/omnis-reports/today-sheet/api.md
// 이 파일이 바뀌면 api.md 도 고치고 맨 위 시각을 바꾼다.
import type { ItemKind, ReviewWhy, TaskChip } from "./rules"

export type Person = { id: string; name: string }

export type TodaySheet = {
  date: string
  brief: TodayTask[]
  review: ReviewCard[]
  done: { brief: boolean; review: boolean }
}

export type TodayTask = {
  id: string
  taskId: string
  title: string
  roomId: string | null
  due: string | null
  lastAt: string | null
  assignees: string[]
  chip: TaskChip
  items: TodayItem[]
}

export type TodayItem = {
  id: string
  kind: ItemKind
  messageId: string
  roomId: string
  author: Person
  to: Person | null
  at: string
  text: string
  label: string | null
  options: string[] | null
  multi: number | null
  note: string | null
}

export type ReviewPiece = {
  key: string
  start: number | null
  end: number | null
  text: string
}

export type ReviewMessage = {
  messageId: string
  author: Person
  at: string
  full: string
  pieces: ReviewPiece[]
}

export type Fact = {
  messageId: string
  author: Person
  at: string
  text: string
}

export type Candidate = {
  taskId: string
  title: string
  assignees: string[]
  lastAt: string | null
  done: boolean
}

export type ReviewCard = {
  id: string
  roomId: string
  roomName: string
  messages: ReviewMessage[]
  fact: Fact | null
  candidates: Candidate[]
  why: ReviewWhy
}

/** 덱에 저장하는 대화 확인 카드 — 화면에 보내지 않는 출처(source)를 조각마다 둔다 */
export type StoredReviewCard = ReviewCard & {
  sources: Record<string, "route" | "gold">
}

export type ConversationPage = {
  room: { id: string; name: string }
  messages: {
    id: string
    author: Person
    at: string
    text: string
    files: { id: string; name: string; mime: string | null }[]
    replyTo: string | null
    /** 답장 대상 미리보기(같은 방 · 지우지 않은 글, 글은 120자까지). 없거나 보일 수 없으면 null */
    replyPreview: { id: string; author: Person; text: string } | null
  }[]
  before: string | null
  after: string | null
}
