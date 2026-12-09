-- 되돌리기: 20261209150000_meeting_note_all_day (회의록 종일 칸)
--
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261209150000_meeting_note_all_day.down.sql
--
-- 칸을 지우면 종일로 남긴 회의록은 「자정 시작 · 끝 없음」 으로만 남는다. 회의록 표 전체를 지울 때는
-- 이 파일 다음에 20261209120000_meeting_note.down.sql 을 돌린다.
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
ALTER TABLE "MeetingNote" DROP COLUMN IF EXISTS "allDay";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261209150000_meeting_note_all_day';
COMMIT;
