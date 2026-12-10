-- 되돌리기: 20261210120000_meeting_note_press_plan (회의록 기사화 여부 칸)
--
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261210120000_meeting_note_press_plan.down.sql
--
-- 칸을 지우면 회의록마다 고른 기사화 여부가 사라진다. 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
ALTER TABLE "MeetingNote" DROP CONSTRAINT IF EXISTS "MeetingNote_pressPlan_check";
ALTER TABLE "MeetingNote" DROP COLUMN IF EXISTS "pressPlan";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261210120000_meeting_note_press_plan';
COMMIT;
