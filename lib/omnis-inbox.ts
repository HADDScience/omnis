// 옴니스가 먼저 말 거는 방 — 사람마다 하나(ChatRoom.inboxOfUserId). 처음 보낼 것이 생길 때 만든다(빈 방을 미리 만들지 않는다).
// OMNIS_DM 이라 권한 · 목록 · 검색 · 알림 끄기가 지금 그대로 맞고, 사람이 글을 쓰면 지금처럼 에이전트가 답한다.
// 이 방은 이름을 첫 질문으로 바꾸지 않고, 「대화 삭제」 · 공유를 두지 않는다(components/messenger/omnis-room.tsx).
import { prisma } from "@/lib/db"
import { Prisma } from "@/generated/prisma"

export const INBOX_NAME = "옴니스"

/** 그 사람의 옴니스 방 id. 없으면 만든다 — 동시에 두 번 불러도 unique 가 하나만 남긴다 */
export async function ensureOmnisInbox(userId: string): Promise<string> {
  const found = await prisma.chatRoom.findUnique({ where: { inboxOfUserId: userId }, select: { id: true } })
  if (found) return found.id
  try {
    const room = await prisma.chatRoom.create({
      data: {
        name: INBOX_NAME,
        kind: "OMNIS_DM",
        createdById: userId,
        inboxOfUserId: userId,
        members: { create: { userId } },
      },
      select: { id: true },
    })
    return room.id
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const again = await prisma.chatRoom.findUnique({ where: { inboxOfUserId: userId }, select: { id: true } })
      if (again) return again.id
    }
    throw err
  }
}

/** 이 방이 누군가의 옴니스 방인가 */
export async function isInboxRoom(roomId: string): Promise<boolean> {
  const r = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { inboxOfUserId: true } })
  return !!r?.inboxOfUserId
}
