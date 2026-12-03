// 채팅 목록의 무지개 테두리 — 내가 든 옴니스 방 가운데 지금 실행 중인 방. 질의 하나로 읽는다(줄마다 묻지 않는다).
import { prisma } from "@/lib/db"
import { runningCutoff } from "./running-rules"

/** 남이 시킨 실행도 같은 방 참여자에게는 온다. 참여자가 아닌 방 · 내가 지운 방은 오지 않는다. 승인 대기는 멈춘 것이다 */
export async function runningRoomIds(userId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ roomId: string }[]>`
    SELECT DISTINCT a."roomId"
      FROM "AgentRun" a
      JOIN "ChatRoom" r ON r.id = a."roomId" AND r.kind = 'OMNIS_DM'
      JOIN "ChatRoomMember" m ON m."roomId" = a."roomId" AND m."userId" = ${userId}
      LEFT JOIN "ChatRoomPref" p ON p."userId" = ${userId} AND p."roomKey" = 'room:' || a."roomId"
     WHERE a.status = 'RUNNING' AND a."updatedAt" > ${runningCutoff()} AND p."hiddenAt" IS NULL`
  return rows.map((r) => r.roomId)
}
