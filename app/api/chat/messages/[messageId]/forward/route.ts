// 글 전달 — GET ?roomId= 는 보내기 전 확인(받는 방 사람이 새로 보게 되는가), POST 는 전달.
// 권한은 전부 lib/chat-forward.ts 가 본다: 볼 수 있는 글만, 쓸 수 있는 방으로만. 없는 것과 못 보는 것은 같은 404
import { NextRequest, NextResponse } from "next/server"
import { apiError, parseJson } from "@/lib/api"
import { authWithIntern as auth } from "@/lib/auth"
import { checkForward, forwardMessage } from "@/lib/chat-forward"
import { MESSAGE_INCLUDE, shapeMessages } from "@/lib/chat-message-shape"
import { prisma } from "@/lib/db"
import { ForwardMessageSchema } from "@/lib/schemas/chat-forward"

interface Props {
  params: Promise<{ messageId: string }>
}

export async function GET(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const roomId = req.nextUrl.searchParams.get("roomId")
  if (!roomId) return apiError(400, "roomId 필수")
  const r = await checkForward(session.user.id, (await params).messageId, roomId)
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json({ wider: r.value.wider, title: r.value.target.title })
}

export async function POST(req: NextRequest, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const parsed = ForwardMessageSchema.safeParse(await parseJson(req))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const r = await forwardMessage({ id: session.user.id, name: session.user.name ?? "" }, { messageId: (await params).messageId, ...parsed.data })
  if (!r.ok) return apiError(r.status, r.error)
  const row = await prisma.chatMessage.findUniqueOrThrow({ where: { id: r.messageId }, include: MESSAGE_INCLUDE })
  return NextResponse.json((await shapeMessages([row], session.user.id))[0], { status: r.replayed ? 200 : 201 })
}
