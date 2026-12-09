-- 되돌리기: 20261209100000_object_change_ledger (P10 장부 네 유형 트리거)
--
-- **트리거 때문에 재고 · 세금계산서 · 입금 · 지식재산권 진행 기록 쓰기가 느려지거나 실패하면 이것부터 돌린다.**
-- 트리거를 걷으면 네 표의 쓰기는 P10 장부 이전과 같아진다. ip 스키마의 원래 트리거는 건드리지 않는다.
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261209100000_object_change_ledger.down.sql
--
-- 마이그레이션 기록 줄도 지운다 — 다음 migrate deploy 가 다시 건다(코드를 되돌리지 않았다면 다시 걸리는 것이 맞다).
-- 처리 안 된 네 표의 ObjectChange 는 남겨 둔다 — 소비기가 처리하고, 유형을 빼면 건너뛴다.
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "CrmStockMove";
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "TaxInvoice";
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "CrmPayment";
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "ip"."progress_entries";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261209100000_object_change_ledger';
COMMIT;
