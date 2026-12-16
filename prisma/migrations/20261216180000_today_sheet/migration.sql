-- 「오늘 할 일」 시트(2026-12-16). 새 표 두 개만 더한다.
-- 되돌리기: prisma/rollbacks/20261216180000_today_sheet.down.sql
CREATE TABLE "TodayDeck" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "brief" JSONB NOT NULL,
    "review" JSONB NOT NULL,
    "quota" INTEGER NOT NULL,
    "briefDone" TIMESTAMP(3),
    "reviewDone" TIMESTAMP(3),
    "pushedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TodayDeck_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TodayDeck_userId_date_key" ON "TodayDeck"("userId", "date");

CREATE TABLE "TodayMark" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "messageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TodayMark_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TodayMark_userId_ref_idx" ON "TodayMark"("userId", "ref");
CREATE INDEX "TodayMark_userId_date_idx" ON "TodayMark"("userId", "date");
