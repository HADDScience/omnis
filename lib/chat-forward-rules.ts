// 채팅 글 전달 — DB 없이 정해지는 규칙과 화면 · 서버가 같이 쓰는 모양(2026-12-31). DB 를 읽고 쓰는 쪽은 lib/chat-forward.ts.
// 계획 · 결정 근거: mydocs/plans/2026-12-31-chat-forward.md
import { kakaoMissingAttachment } from "@/lib/kakao-placeholder"
import { visibleBody } from "@/lib/attachment-text"
import type { MeetingCard } from "@/lib/meeting-card"

/** 한마디 상한 */
export const FORWARD_COMMENT_MAX = 2000

export const forwardFilePath = (fileId: string) => `/api/files/${fileId}/raw?shared=1`
/** 실물을 다른 파일과 함께 쓰는 첨부인가 — path 에 표시해 보통 파일을 열 때 DB 를 한 번 더 읽지 않는다(lib/file-object.ts) */
export const isSharedFilePath = (path: string) => path.startsWith("/api/files/") && path.endsWith("/raw?shared=1")

export interface ForwardSourceRow {
  content: string
  kind: string
  deletedAt: Date | null
  sourceId: string | null
  authorId: string
  /** 카톡에서 옮긴 바깥 사람의 글 — 작성자는 시스템 계정이지만 사람이 쓴 글이다 */
  external: boolean
  roomKind: string
  files: number
}

/** 전달할 수 없는 글이면 까닭. 볼 수 없는 글은 여기 오기 전에 404 로 끝난다 */
export function forwardRefusal(m: ForwardSourceRow, me: string, systemUserId: string): string | null {
  if (m.deletedAt) return "지운 글은 전달할 수 없어요"
  // 옴니스 답에는 묻는 사람 권한으로 모은 자료가 섞인다. 대화를 보여 줄 때는 「공유」 를 쓴다(lib/omnis-session-share.ts)
  if (m.roomKind === "OMNIS_DM") return "옴니스와 나눈 대화는 전달할 수 없어요"
  if (m.kind !== "NORMAL" || (m.authorId === systemUserId && !m.external) || m.content.startsWith("🤖") || m.content.startsWith("__TASK_CREATED__:"))
    return "옴니스가 남긴 글은 전달할 수 없어요"
  // 주간보고는 낸 사람이 올릴 방을 고른다(2026-12-31) — 남이 다른 방으로 옮기지 않는다
  if (m.sourceId?.startsWith("weekly-report:") && m.authorId !== me) return "다른 사람의 주간보고는 전달할 수 없어요"
  if (kakaoMissingAttachment({ sourceId: m.sourceId, content: m.content, files: Array(m.files).fill(null) })) return "첨부 원본이 없는 글은 전달할 수 없어요"
  if (!visibleBody(m.content).trim() && m.files === 0) return "전달할 내용이 없어요"
  return null
}

/**
 * ChatMessage.content 에 넣을 글 — 검색 · 방 목록 · 답장 인용 · 옴니스 AI · MCP 가 이것을 읽는다.
 * 원래 쓴 사람을 글 안에 적어, 어디서 읽어도 전달한 사람의 말로 오인하지 않게 한다. 화면은 이 글 대신 forward 칸을 그린다
 */
export function forwardContent(input: { comment: string | null; authorName: string; body: string }): string {
  return [input.comment, `[전달 · ${input.authorName}]${input.body ? `\n${input.body}` : ""}`].filter(Boolean).join("\n\n")
}

/** 회의록 스냅샷 — 카드와 PDF 가 쓰는 것만. 회의록 id · 업무 이름 · 근거 글은 넣지 않는다 */
export interface ForwardedMeeting {
  card: Omit<MeetingCard, "id">
  author: string
  startsAt: string
  people: { name: string; affiliation: string | null; inside: boolean }[]
}

/** 화면에 보내는 전달 정보 */
export interface ForwardView {
  authorName: string
  sentAt: string
  comment: string | null
  body: string
  /** 보는 사람이 원래 글을 읽을 수 있을 때만 — 아니면 방이 있다는 것도 보내지 않는다 */
  source: { title: string; href: string } | null
}
