-- 채팅 글 전달 (2026-12-31) — 표 하나 · 빈 칸 하나 추가만. 기존 행은 바꾸지 않는다
-- AlterTable
ALTER TABLE "File" ADD COLUMN "sourceFileId" TEXT;

-- CreateTable
CREATE TABLE "ChatMessageForward" (
    "messageId" TEXT NOT NULL,
    "sourceMessageId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "comment" TEXT,
    "body" TEXT NOT NULL,
    "meeting" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatMessageForward_pkey" PRIMARY KEY ("messageId")
);

-- CreateIndex
CREATE INDEX "ChatMessageForward_sourceMessageId_idx" ON "ChatMessageForward"("sourceMessageId");

-- AddForeignKey
ALTER TABLE "ChatMessageForward" ADD CONSTRAINT "ChatMessageForward_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
