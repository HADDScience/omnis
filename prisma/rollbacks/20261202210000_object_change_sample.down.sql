-- 되돌리기: 20261202210000_object_change_sample (P9 샘플 요청 트리거)
--
-- **트리거 때문에 샘플 요청 쓰기가 느려지거나 실패하면 이것부터 돌린다.** 트리거를 걷으면 CrmSampleRequest 쓰기는 P9 이전과 같아진다.
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261202210000_object_change_sample.down.sql
--
-- 마이그레이션 기록 줄도 지운다 — 다음 migrate deploy 가 다시 건다(코드를 되돌리지 않았다면 다시 걸리는 것이 맞다).
-- 처리 안 된 CrmSampleRequest 의 ObjectChange 는 남겨 둔다 — 소비기가 처리하고, 유형을 빼면 건너뛴다.
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "CrmSampleRequest";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261202210000_object_change_sample';
COMMIT;
