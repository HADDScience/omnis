-- 되돌리기: 20261209120000_meeting_note (회의록 M1)
--
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261209120000_meeting_note.down.sql
--
-- 표를 지우면 회의록 속(안건 · 참석자 구조)이 사라진다. 겉 글(ChatMessage)과 첨부는 남는다.
-- 처리 안 된 MeetingNote 의 ObjectChange 는 남겨 둔다 — 소비기가 처리하고, 유형을 빼면 건너뛴다.
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "MeetingNote";
DROP TABLE IF EXISTS "MeetingNote";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261209120000_meeting_note';
COMMIT;
