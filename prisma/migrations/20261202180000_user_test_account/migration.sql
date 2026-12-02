-- 시험 계정 표시 (2026-12-02) — 에이전트가 운영에서 측정 · 회귀 질문을 할 때 쓰는 계정(lib/test-accounts.ts).
-- 권한은 일반 구성원과 같고, 구성원 목록 · 멘션 · 담당자 고르기 · 통계 · 설문 · 알림 · 회사 AI 월 예산에서 빠진다.
--
-- 다시 돌려도 같은 결과가 되게 쓴다(IF NOT EXISTS). 데모 미리보기가 PR 브랜치에서 공용 데모 DB 에
-- migrate deploy 를 건다(migration-traps.md). 이름은 처음부터 최종 이름이다 — 바꾸지 않는다.
-- 되돌리기: prisma/rollbacks/20261202180000_user_test_account.down.sql
SET lock_timeout = '5s';

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "isTestAccount" BOOLEAN NOT NULL DEFAULT false;
