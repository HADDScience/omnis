-- 되돌리기: 20261203100000_notification_snooze (알림 미루기)
--
-- **코드를 먼저 되돌린다.** 칼럼을 읽는 코드가 남아 있으면 알림 조회가 실패한다.
-- 미뤄 둔 알림은 바로 응답 대기로 돌아온다. 닫은 「업무 수락」은 다시 열지 않는다 — 끝난 업무의 알림이다.
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261203100000_notification_snooze.down.sql
--
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
ALTER TABLE "Notification" DROP COLUMN IF EXISTS "snoozedUntil";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100000_notification_snooze';
COMMIT;
