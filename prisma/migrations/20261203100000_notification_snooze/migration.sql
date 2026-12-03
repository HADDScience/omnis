-- 「아직이요」로 미룬 알림을 다시 묻기 위한 칼럼.
SET lock_timeout = '5s';
ALTER TABLE "Notification" ADD COLUMN "snoozedUntil" TIMESTAMP(3);

-- 이미 끝난 업무에 남은 「업무 수락」을 닫는다(시각은 Prisma 와 같이 UTC 로 적는다).
UPDATE "Notification" n
SET "resolvedAt" = timezone('UTC', now())
FROM "Task" t
WHERE t."id" = n."entityId"
  AND t."status" = 'DONE'
  AND n."actionType" = 'accept_task'
  AND n."resolvedAt" IS NULL;
