// 글 전달 도구(2026-12-31) — 채팅 메뉴 「전달」 과 같은 함수(lib/chat-forward.ts)를 쓴다. 권한도 그 함수가 본다.
// 받는 방은 post_message 의 room 과 같은 규칙으로 고르고, 업무방은 업무 슬러그 · ID 로 받는다.
import { prismaAll } from "@/lib/db"
import { checkForward, forwardMessage } from "@/lib/chat-forward"
import { FORWARD_COMMENT_MAX } from "@/lib/chat-forward-rules"
import { readableRooms } from "@/lib/chat-feed"
import { pickPostTarget } from "@/lib/chat-room-pick"
import { COMPANY_ROOM_ID } from "@/lib/chat-rooms"
import { blocked, clip, str, type Planner } from "./planned"

const T = "글 전달"
const kst = (d: Date) => d.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)

/** 방 말 → 방 id. 볼 수 있는지는 checkForward 가 다시 본다 */
async function roomIdOf(ref: string, userId: string): Promise<{ id: string } | { problem: string }> {
  const t = pickPostTarget(await readableRooms(userId), ref, userId)
  if (t.kind === "company") return { id: COMPANY_ROOM_ID }
  if (t.kind === "room" || t.kind === "omnis") return { id: t.room.id }
  if (t.kind === "self") return t.room ? { id: t.room.id } : { problem: "아직 「나와의 대화」 가 없습니다 — post_message 로 room=\"me\" 에 글을 하나 남기면 생깁니다" }
  if (t.kind === "many")
    return { problem: [`「${ref}」 에 맞는 방이 ${t.rooms.length}개라 전달하지 않았습니다. room 에 방 ID 를 주세요.`, ...t.rooms.slice(0, 10).map((r) => `- ${r.title} · 방 ID ${r.id}`)].join("\n") }
  const task = await prismaAll.task.findFirst({ where: { OR: [{ id: ref }, { slug: ref.replace(/^#/, "") }] }, select: { id: true } })
  // 못 보는 업무는 checkForward 가 없는 방과 같은 답을 한다
  return { id: task?.id ?? ref }
}

export const planForwardMessage: Planner = async (args, caller) => {
  const message = str(args.message)
  const ref = str(args.room)
  const comment = str(args.comment)
  if (!message || !ref) return blocked(T, message || "(글 없음)", "message(글 ID)와 room(받는 방)이 필요합니다")
  if (comment.length > FORWARD_COMMENT_MAX) return blocked(T, message, `comment 는 ${FORWARD_COMMENT_MAX}자까지입니다`)
  const room = await roomIdOf(ref, caller.userId)
  if ("problem" in room) return blocked(T, message, room.problem)
  const c = await checkForward(caller.userId, message, room.id)
  if (!c.ok) return blocked(T, message, c.status === 404 ? `${c.error} — 글 ID 는 list_chat, 방은 list_rooms 로 확인하세요` : c.error)
  const { target, wider, source } = c.value
  return {
    title: T,
    target: `「${target.title}」 로`,
    changes: [
      { label: "받는 방", before: null, after: target.title },
      { label: "원래 쓴 사람", before: null, after: `${source.authorName} · ${kst(source.sentAt)}` },
      { label: source.meetingTitle ? "회의록" : "글", before: null, after: source.meetingTitle ?? (clip(source.body) || "(첨부만)") },
      ...(source.files.length ? [{ label: "첨부", before: null, after: source.files.join(", ") }] : []),
      ...(comment ? [{ label: "한마디", before: null, after: clip(comment) }] : []),
    ],
    ...(wider ? { warning: "이 방 사람들도 보게 됩니다" } : {}),
    confirmLabel: "전달",
    risk: "받는 방에 내 이름으로 글이 올라가고 그 방의 보통 글과 같은 알림이 갑니다. 그 글과 첨부만 열리고 원래 방은 열리지 않습니다.",
    run: async () => {
      const r = await forwardMessage({ id: caller.userId, name: caller.name }, { messageId: message, roomId: room.id, comment })
      return r.ok ? { ok: true, id: r.messageId, text: `「${r.target.title}」 에 전달했습니다 (글 ID ${r.messageId}).` } : { ok: false, error: r.error }
    },
  }
}
