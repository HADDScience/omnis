-- 옴니스 코어 P9 (2026-12-02) — 샘플 요청(CrmSampleRequest)을 유형 sample 로 등록하며 변경 트리거를 건다.
-- 등록 유형의 표에는 P4 와 같은 트리거가 걸려 있어야 한다(lib/objects/change.test.ts 가 대조한다).
-- 트리거 함수 omnis_capture_change() 는 P4(20261127235000_object_change)가 만든 것을 그대로 쓴다.
--
-- 다시 돌려도 같은 결과가 되게 쓴다(지우고 다시 건다). 데모 미리보기가 PR 브랜치에서 공용 데모 DB 에
-- migrate deploy 를 건다(migration-traps.md). 이름은 처음부터 최종 이름이다 — 바꾸지 않는다.
-- 되돌리기: prisma/rollbacks/20261202210000_object_change_sample.down.sql
SET lock_timeout = '5s';

DROP TRIGGER IF EXISTS "omnis_capture_change" ON "CrmSampleRequest";
CREATE TRIGGER "omnis_capture_change" AFTER INSERT OR UPDATE OR DELETE ON "CrmSampleRequest"
  FOR EACH ROW EXECUTE FUNCTION omnis_capture_change();
