// 이미 넣은 카톡 글을 이식이 나중에 고칠 때 — 첨부를 붙이고 자리표시를 빼거나, 업무에 잇거나 떼거나, 가릴 때.
//
// 앱은 남이 고치거나 지운 글을 `changedAt` 으로 다시 받아 간다(lib/chat-cursor.ts changedSince, 폴링 changes=1).
// 메시지 수정 · 삭제 API 와 업무 잇기(lib/chat-post.ts)가 모두 `changedAt: new Date()` 를 남기는 것과 같게 한다.
// 이 값을 남기지 않으면 고치기 전에 글을 읽어 간 화면은 새로고침 전까지 옛 모습으로 남는다
// (사진을 붙였는데 「카톡 원본에만 있음」 자리표시가 그대로 보인 일, 2026-12-28).
//
// 알림 · 재구성은 타지 않고, 고친 표시(editedAt)도 달지 않는다 — 사람이 고친 게 아니다.
import { stripAttachmentPlaceholder } from "./steps/media-match"

/** 이식이 글을 고쳤다는 표시 — 앱과 같이 지금 시각 */
export const changedNow = (now: Date = new Date()) => ({ changedAt: now })

/** 고칠 글을 다루는 최소 모양 — 단위 시험이 DB 없이 가짜를 넣는다 */
export interface MessageWriter {
  chatMessage: {
    update(args: { where: { id: string }; data: { content?: string; changedAt: Date } }): Promise<unknown>
    updateMany(args: { where: Record<string, unknown>; data: { taskId: string | null; changedAt: Date } }): Promise<{ count: number }>
  }
}

/**
 * 첨부가 하나라도 붙은 글 — 본문의 자리표시를 빼고, 빼지 않아도 changedAt 은 남긴다(첨부가 늘어난 것도 바뀐 것이다).
 * 돌려주는 값은 자리표시를 뺀 글 수.
 */
export async function markAttached(db: MessageWriter, ids: Iterable<string>, contentOf: Map<string, string>, now: Date = new Date()) {
  let stripped = 0
  for (const id of ids) {
    const before = contentOf.get(id) ?? ""
    const after = stripAttachmentPlaceholder(before)
    if (after !== before) stripped++
    await db.chatMessage.update({ where: { id }, data: after !== before ? { content: after, ...changedNow(now) } : changedNow(now) })
  }
  return stripped
}

/** 카톡 원문 글들을 업무에 잇는다. 이미 다른 업무에 이어진 글은 건드리지 않는다 */
export function linkToTask(db: MessageWriter, sourceIds: string[], taskId: string, now: Date = new Date()) {
  return db.chatMessage.updateMany({ where: { sourceId: { in: sourceIds }, taskId: null }, data: { taskId, ...changedNow(now) } })
}

/** 업무와 무관하다고 판정한 글을 그 업무에서 뗀다. 글은 방에 그대로다 */
export function unlinkFromTask(db: MessageWriter, ids: string[], taskId: string, now: Date = new Date()) {
  return db.chatMessage.updateMany({ where: { id: { in: ids }, taskId }, data: { taskId: null, ...changedNow(now) } })
}
