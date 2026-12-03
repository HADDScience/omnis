// 채팅 목록의 무지개 테두리 — 내가 든 옴니스 방 가운데 지금 실행 중인 방. 질의 하나로 읽는다(줄마다 묻지 않는다).
import { prisma } from "@/lib/db"
import { handoverCutoff, runningCutoff } from "./running-rules"

/**
 * 남이 시킨 실행도 같은 방 참여자에게는 온다. 참여자가 아닌 방 · 내가 지운 방은 오지 않는다. 승인 대기는 멈춘 것이다.
 * 답이 막 끝났고 저절로 나갈 글이 쌓여 있으면(입력 큐) 다음 실행이 열리기 전이라도 실행 중이다 — 사이에 테두리가 꺼지지 않게.
 * 멈춰 둔 글 · 승인 대기 · 그 사람이 다른 방에서 답을 받는 중이면 나갈 글이 아니다(queue-rules.ts 와 같은 조건)
 */
export async function runningRoomIds(userId: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ roomId: string }[]>`
    SELECT DISTINCT a."roomId"
      FROM "AgentRun" a
      JOIN "ChatRoom" r ON r.id = a."roomId" AND r.kind = 'OMNIS_DM'
      JOIN "ChatRoomMember" m ON m."roomId" = a."roomId" AND m."userId" = ${userId}
      LEFT JOIN "ChatRoomPref" p ON p."userId" = ${userId} AND p."roomKey" = 'room:' || a."roomId"
     WHERE p."hiddenAt" IS NULL
       AND ((a.status = 'RUNNING' AND a."updatedAt" > ${runningCutoff()})
         OR (a.status = 'DONE' AND a."updatedAt" > ${handoverCutoff()}
             AND EXISTS (SELECT 1 FROM "AgentQueueItem" q
                          WHERE q."roomId" = a."roomId" AND q.status = 'WAITING' AND q."heldReason" IS NULL
                            AND NOT EXISTS (SELECT 1 FROM "AgentRun" b WHERE b."userId" = q."userId" AND b.status = 'RUNNING' AND b."updatedAt" > ${runningCutoff()}))
             AND NOT EXISTS (SELECT 1 FROM "AgentRun" c WHERE c."roomId" = a."roomId" AND c.status = 'AWAITING_APPROVAL')))`
  return rows.map((r) => r.roomId)
}
