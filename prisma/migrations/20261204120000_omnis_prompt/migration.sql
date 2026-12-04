-- 옴니스가 먼저 말 거는 통로(2026-12-04, PR3). 새 표 둘과 nullable 칸 하나만 더한다.
-- 되돌리기: prisma/rollbacks/20261204120000_omnis_prompt.down.sql
ALTER TABLE "ChatRoom" ADD COLUMN "inboxOfUserId" TEXT;
CREATE UNIQUE INDEX "ChatRoom_inboxOfUserId_key" ON "ChatRoom"("inboxOfUserId");

CREATE TABLE "OmnisPrompt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "refType" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "sendAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "surface" TEXT NOT NULL DEFAULT 'inbox',
    "messageId" TEXT,
    "batchId" TEXT,
    "sentAt" TIMESTAMP(3),
    "seenAt" TIMESTAMP(3),
    "answeredAt" TIMESTAMP(3),
    "answer" TEXT,
    "answerData" JSONB,
    "answeredVia" TEXT,
    "snoozedUntil" TIMESTAMP(3),
    "remindCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OmnisPrompt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OmnisPrompt_dedupeKey_key" ON "OmnisPrompt"("dedupeKey");
CREATE INDEX "OmnisPrompt_userId_status_sendAfter_idx" ON "OmnisPrompt"("userId", "status", "sendAfter");
CREATE INDEX "OmnisPrompt_refType_refId_idx" ON "OmnisPrompt"("refType", "refId");
CREATE INDEX "OmnisPrompt_messageId_idx" ON "OmnisPrompt"("messageId");

CREATE TABLE "OmnisPromptPref" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 0,
    "ignoredStreak" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3),
    "mutedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OmnisPromptPref_pkey" PRIMARY KEY ("userId", "kind")
);
