-- 반복 업무 (2026-12-30) — 표 둘 · 형 하나 추가만. 기존 표의 칸은 바꾸지 않는다
-- CreateEnum
CREATE TYPE "TaskSeriesFreq" AS ENUM ('WEEKLY', 'BIWEEKLY', 'MONTHLY');

-- CreateTable
CREATE TABLE "TaskSeries" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "instructorId" TEXT NOT NULL,
    "roomId" TEXT,
    "visibility" "TaskVisibility" NOT NULL DEFAULT 'PUBLIC',
    "projectId" TEXT,
    "productId" TEXT,
    "parentTaskId" TEXT,
    "priority" "Priority" NOT NULL DEFAULT 'NORMAL',
    "background" TEXT,
    "checklist" TEXT[],
    "freq" "TaskSeriesFreq" NOT NULL,
    "rotate" BOOLEAN NOT NULL DEFAULT false,
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskSeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskSeriesRound" (
    "id" TEXT NOT NULL,
    "seriesId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueDate" TEXT NOT NULL,
    "assigneeIds" TEXT[],
    "skipped" BOOLEAN NOT NULL DEFAULT false,
    "createdTaskAt" TIMESTAMP(3),
    "taskId" TEXT,
    "announcedAt" TIMESTAMP(3),
    "announcingAt" TIMESTAMP(3),
    "blockedAt" TIMESTAMP(3),

    CONSTRAINT "TaskSeriesRound_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TaskSeries_instructorId_idx" ON "TaskSeries"("instructorId");

-- CreateIndex
CREATE INDEX "TaskSeries_stoppedAt_idx" ON "TaskSeries"("stoppedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TaskSeriesRound_taskId_key" ON "TaskSeriesRound"("taskId");

-- CreateIndex
CREATE INDEX "TaskSeriesRound_createdTaskAt_idx" ON "TaskSeriesRound"("createdTaskAt");

-- CreateIndex
CREATE UNIQUE INDEX "TaskSeriesRound_seriesId_seq_key" ON "TaskSeriesRound"("seriesId", "seq");

-- AddForeignKey
ALTER TABLE "TaskSeries" ADD CONSTRAINT "TaskSeries_instructorId_fkey" FOREIGN KEY ("instructorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskSeriesRound" ADD CONSTRAINT "TaskSeriesRound_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "TaskSeries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskSeriesRound" ADD CONSTRAINT "TaskSeriesRound_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

