-- 되돌리기: 20261202180000_user_test_account (시험 계정 표시)
--
-- 코드를 먼저 되돌린 뒤에 건다 — 칼럼을 읽는 코드가 남아 있으면 깨진다.
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261202180000_user_test_account.down.sql
--
-- 시험 계정 행은 지우지 않는다. 표시가 사라지면 일반 구성원으로 보이므로 먼저 막는다(isActive = false, MCP 토큰 폐기).
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';

UPDATE ip.mcp_tokens SET revoked_at = now()
 WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM "User" WHERE "isTestAccount" = true);
UPDATE "User" SET "isActive" = false WHERE "isTestAccount" = true;
ALTER TABLE "User" DROP COLUMN IF EXISTS "isTestAccount";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261202180000_user_test_account';
