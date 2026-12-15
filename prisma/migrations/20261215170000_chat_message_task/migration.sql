-- 메시지–업무 연결표(2026-12-15 설계서 §4). 표만 만든다 — 기존 글의 백필은 scripts/backfill-message-task-links.ts(기본 건식).
-- 멱등: 데모 미리보기 빌드도 같은 마이그레이션을 받는다.
CREATE TABLE IF NOT EXISTS "ChatMessageTask" (
    "messageId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "primary" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL,
    "pieceStart" INTEGER,
    "pieceEnd" INTEGER,
    "confidence" DOUBLE PRECISION,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "ChatMessageTask_pkey" PRIMARY KEY ("messageId","taskId")
);

CREATE INDEX IF NOT EXISTS "ChatMessageTask_taskId_createdAt_idx" ON "ChatMessageTask"("taskId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "ChatMessageTask" ADD CONSTRAINT "ChatMessageTask_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ChatMessageTask" ADD CONSTRAINT "ChatMessageTask_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
