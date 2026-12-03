-- 옴니스 방 입력 큐(2026-12-03). 새 표 하나만 더한다 — 기존 표는 건드리지 않는다.
-- 되돌리기: prisma/rollbacks/20261203100000_agent_queue.down.sql
CREATE TYPE "AgentQueueStatus" AS ENUM ('WAITING', 'SENT', 'REMOVED');

CREATE TABLE "AgentQueueItem" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "clientId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "fileIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "AgentQueueStatus" NOT NULL DEFAULT 'WAITING',
    "heldReason" TEXT,
    "messageId" TEXT,
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentQueueItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AgentQueueItem_seq_key" ON "AgentQueueItem"("seq");
CREATE UNIQUE INDEX "AgentQueueItem_clientId_key" ON "AgentQueueItem"("clientId");
CREATE UNIQUE INDEX "AgentQueueItem_messageId_key" ON "AgentQueueItem"("messageId");
CREATE INDEX "AgentQueueItem_roomId_status_seq_idx" ON "AgentQueueItem"("roomId", "status", "seq");
CREATE INDEX "AgentQueueItem_userId_status_idx" ON "AgentQueueItem"("userId", "status");
CREATE INDEX "AgentQueueItem_runId_idx" ON "AgentQueueItem"("runId");
