-- 분류 확인 — 사람 정답(2026-12-16). 새 표 하나만 더한다.
-- 되돌리기: prisma/rollbacks/20261216120000_route_label.down.sql
CREATE TABLE "RouteLabel" (
    "id" TEXT NOT NULL,
    "pieceKey" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "promptId" TEXT,
    "source" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "taskId" TEXT,
    "newName" TEXT,
    "shown" JSONB NOT NULL,
    "via" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouteLabel_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RouteLabel_pieceKey_idx" ON "RouteLabel"("pieceKey");
CREATE INDEX "RouteLabel_userId_createdAt_idx" ON "RouteLabel"("userId", "createdAt");
CREATE INDEX "RouteLabel_messageId_idx" ON "RouteLabel"("messageId");
