-- 옴니스 AI 권한 모드(2026-12-01) — 사람마다 매번 묻기 · 자동 승인 · 읽기만. lib/agent/permission-mode.ts
-- 기본값 ASK 가 이 기능 전의 동작(쓰기는 모두 확인 카드)이라 있던 사람은 그대로다.
-- 다시 돌려도 같은 결과가 되게 쓴다(데모 미리보기가 먼저 적용할 수 있다 — migration-traps.md).
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "agentPermissionMode" TEXT NOT NULL DEFAULT 'ASK';
