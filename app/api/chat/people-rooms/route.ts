import { after, NextRequest, NextResponse } from "next/server"
import { authWithIntern as auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { loadPeopleRoom, startPeopleRoom } from "@/lib/chat-people"
import { callOmnisFromRoom } from "@/lib/omnis-mention"
import { CreatePeopleRoomSchema } from "@/lib/schemas/chat-room"

export const runtime = "nodejs"

/**
 * 「사람과 대화」 — { userIds | self, name?, message? }. 1명이면 1:1, 2명 이상이면 단톡방, self 면 나와의 대화.
 * 방은 첫 글과 함께 생긴다(lib/chat-people.ts startPeopleRoom):
 * - message 없이: 있는 1:1 · 나와의 대화면 { roomId, existing: true }, 없으면 { draft } — 아무것도 만들지 않는다
 * - message 와 함께: 방 · 참여자 · 첫 글을 한 번에 만들고 { roomId, existing, messageId } (201)
 * 구성원 누구나 만든다(작업지시자 결정 2026-10-28)
 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = CreatePeopleRoomSchema.safeParse(body)
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")

  const me = { id: session.user.id, name: session.user.name ?? "" }
  const { self, userIds, name, message } = parsed.data
  const result = await startPeopleRoom(me, self ? { self: true } : { userIds: userIds!, name }, message)
  if (!result.ok) return apiError(result.status, result.error)
  const value = result.value
  if ("draft" in value) return NextResponse.json(value)
  const posted = value.message
  if (posted) {
    // @옴니스 — 방 글쓰기(app/api/chat/messages POST)와 같다. 글은 바로 돌려주고 세션은 응답 뒤에
    after(async () => {
      const room = await loadPeopleRoom(value.roomId, me.id)
      await callOmnisFromRoom({
        room: { id: value.roomId, memberIds: room?.members.map((m) => m.id) ?? [me.id] },
        message: { content: posted.content, sourceId: posted.sourceId },
        requester: me,
      }).catch((err) => console.error("[chat] @옴니스 세션 실패", { roomId: value.roomId, err }))
    })
  }
  return NextResponse.json(
    { roomId: value.roomId, kind: value.kind, existing: value.existing, messageId: posted?.id ?? null },
    { status: value.existing ? 200 : 201 },
  )
}
