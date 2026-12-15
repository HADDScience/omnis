-- 업무 완료 시각. 기존 완료 업무는 scripts/backfill-completed-at.ts 가 남은 기록으로 채운다(기록이 없으면 비워 둔다)
ALTER TABLE "Task" ADD COLUMN "completedAt" TIMESTAMP(3);
