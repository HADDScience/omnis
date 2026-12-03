-- 되돌리기: 20261203100000_agent_queue (옴니스 방 입력 큐)
-- 먼저 코드를 되돌린 뒤 돌린다. 아직 보내지 않은(WAITING) 글은 표와 함께 사라진다 — 먼저 확인한다:
--   SELECT count(*) FROM "AgentQueueItem" WHERE "status" = 'WAITING';
-- 대상 DB 를 먼저 찍고 확인한다. 운영은 작업지시자 승인 뒤에만.
SET lock_timeout = '5s';
BEGIN;
DROP TABLE IF EXISTS "AgentQueueItem";
DROP TYPE IF EXISTS "AgentQueueStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100000_agent_queue';
COMMIT;
