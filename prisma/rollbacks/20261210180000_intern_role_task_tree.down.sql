-- 되돌리기: 20261210180000_intern_role_task_tree (인턴 역할 · 초대 링크 · 업무 위계)
--
-- prisma migrate deploy 는 이 폴더를 읽지 않는다 — 손으로 돌린다. 다시 돌려도 된다(IF EXISTS).
--
--   psql "$POSTGRES_URL_NON_POOLING" -v ON_ERROR_STOP=1 -f prisma/rollbacks/20261210180000_intern_role_task_tree.down.sql
--
-- 인턴 계정이 남아 있으면 멈춘다(역할 값을 뺄 수 없다) — 먼저 scripts/intern.ts promote 로 직원으로 바꾸거나 비활성으로 정리한다.
-- 업무 위계(parentTaskId)가 지워지면 하위 업무는 모두 맨 위로 올라간다. 운영은 작업지시자 승인 뒤에만.

SET lock_timeout = '5s';
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "User" WHERE "role"::text = 'INTERN') THEN
    RAISE EXCEPTION '인턴 계정이 남아 있다 — 되돌리기를 멈춘다';
  END IF;
END $$;
DROP TABLE IF EXISTS "InviteLink";
DROP TABLE IF EXISTS "InternGrant";
ALTER TABLE "Task" DROP CONSTRAINT IF EXISTS "Task_parentTaskId_fkey";
ALTER TABLE "Task" DROP CONSTRAINT IF EXISTS "Task_parentTaskId_not_self_check";
DROP INDEX IF EXISTS "Task_parentTaskId_idx";
ALTER TABLE "Task" DROP COLUMN IF EXISTS "parentTaskId";
ALTER TABLE "User" DROP COLUMN IF EXISTS "accessUntil";
-- 열거형에서 값 빼기: 새 형을 만들어 바꿔 끼운다
ALTER TYPE "Role" RENAME TO "Role_old";
CREATE TYPE "Role" AS ENUM ('ADMIN', 'MEMBER');
ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role" USING ("role"::text::"Role");
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'MEMBER';
DROP TYPE "Role_old";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261210180000_intern_role_task_tree';
COMMIT;
