// 입력 큐의 규칙 — 순수 함수(DB 없음). 시험: lib/agent/queue-rules.test.ts. DB 쪽은 lib/agent/queue.ts
//
//   1. 한 방에 실행은 하나. 그 방에 도는 실행(RUNNING)이나 확인 대기(AWAITING_APPROVAL)가 있으면 아무것도 보내지 않는다
//   2. 사람별로 나눈다 — 한 실행에는 한 사람의 글만. 사람 순서는 먼저 쌓인 순
//   3. 다른 방에서 답을 받는 중인 사람은 건너뛴다(한 사람에 실행 하나)
//   4. 멈춘 글(heldReason)은 사람이 보내기를 누를 때까지 보내지 않는다

/** 한 사람이 한 방에 쌓아 둘 수 있는 글 수 */
export const QUEUE_MAX = 20

export interface QueueRow {
  id: string
  seq: number
  userId: string
  heldReason: string | null
}

/** 살아 있는 실행 — RUNNING 은 5분 안에 갱신된 것만(부르는 쪽이 거른다) */
export interface LiveRun {
  roomId: string
  userId: string
  status: string
}

export interface QueueBatch {
  userId: string
  ids: string[]
}

/** 지금 이 방에서 보낼 묶음. 보낼 것이 없거나 아직 차례가 아니면 null */
export function nextBatch(roomId: string, rows: QueueRow[], live: LiveRun[]): QueueBatch | null {
  if (live.some((r) => r.roomId === roomId)) return null
  const ready = rows.filter((r) => !r.heldReason).sort((a, b) => a.seq - b.seq)
  const busy = new Set(live.filter((r) => r.status === "RUNNING").map((r) => r.userId))
  const first = ready.find((r) => !busy.has(r.userId))
  if (!first) return null
  return { userId: first.userId, ids: ready.filter((r) => r.userId === first.userId).map((r) => r.id) }
}

/** 실행이 이 상태로 끝나면 그 사람 · 그 방의 큐를 멈춘다. 보내도 되면 null */
export function holdReasonFor(status: string): string | null {
  return status === "STOPPED" || status === "FAILED" || status === "LIMIT" ? status : null
}

/** 큐의 글 하나 → 모델에 줄 글. 여럿이면 어느 글에 어떤 파일이 붙었는지 이름을 남긴다 */
export function batchQuestion(questions: { content: string; fileNames: string[] }[]): string {
  if (questions.length === 1) return questions[0].content
  return questions.map((q) => (q.fileNames.length ? `${q.content}\n(이 글의 첨부: ${q.fileNames.join(" · ")})` : q.content)).join("\n\n")
}
