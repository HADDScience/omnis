-- 옴니스 코어 P10 (2026-12-09) — 장부 네 유형(stock_move · tax_invoice · payment · ip_progress)을 등록하며 변경 트리거를 건다.
-- 등록 유형의 표에는 P4 와 같은 트리거가 걸려 있어야 한다(lib/objects/change.test.ts 가 대조한다).
-- 트리거 함수 omnis_capture_change() 는 P4(20261127235000_object_change)가 만든 것을 그대로 쓴다.
-- ip.progress_entries 는 Prisma 밖 표다. 이미 걸린 ip 트리거(normalize_source · touch · apply · audit)는 건드리지 않는다.
--
-- 다시 돌려도 같은 결과가 되게 쓴다(지우고 다시 건다). 이름은 처음부터 최종 이름이다 — 바꾸지 않는다.
-- 되돌리기: prisma/rollbacks/20261209100000_object_change_ledger.down.sql
SET lock_timeout = '5s';

DROP TRIGGER IF EXISTS "omnis_capture_change" ON "CrmStockMove";
CREATE TRIGGER "omnis_capture_change" AFTER INSERT OR UPDATE OR DELETE ON "CrmStockMove"
  FOR EACH ROW EXECUTE FUNCTION omnis_capture_change();
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "TaxInvoice";
CREATE TRIGGER "omnis_capture_change" AFTER INSERT OR UPDATE OR DELETE ON "TaxInvoice"
  FOR EACH ROW EXECUTE FUNCTION omnis_capture_change();
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "CrmPayment";
CREATE TRIGGER "omnis_capture_change" AFTER INSERT OR UPDATE OR DELETE ON "CrmPayment"
  FOR EACH ROW EXECUTE FUNCTION omnis_capture_change();
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "ip"."progress_entries";
CREATE TRIGGER "omnis_capture_change" AFTER INSERT OR UPDATE OR DELETE ON "ip"."progress_entries"
  FOR EACH ROW EXECUTE FUNCTION omnis_capture_change();
