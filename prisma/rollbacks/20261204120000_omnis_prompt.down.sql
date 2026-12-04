-- 20261204120000_omnis_prompt 되돌리기. 먼저 OMNIS_PROACTIVE=off 로 배포한 뒤에 돌린다.
DROP TABLE IF EXISTS "OmnisPromptPref";
DROP TABLE IF EXISTS "OmnisPrompt";
DROP INDEX IF EXISTS "ChatRoom_inboxOfUserId_key";
ALTER TABLE "ChatRoom" DROP COLUMN IF EXISTS "inboxOfUserId";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204120000_omnis_prompt';
