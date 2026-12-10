-- 회의록 기사화 여부(2026-12-10) — 회의 · 행사 기록을 홈페이지 기사(뉴스)로 낼지. planned 기사화 · none 안 함 · undecided 미정(기본).
-- 칸 하나를 더할 뿐 기존 행은 미정으로 남는다. 앞 마이그레이션은 고치지 않고 새로 더한다.
-- 되돌리기: prisma/rollbacks/20261210120000_meeting_note_press_plan.down.sql
SET lock_timeout = '5s';

ALTER TABLE "MeetingNote" ADD COLUMN IF NOT EXISTS "pressPlan" TEXT NOT NULL DEFAULT 'undecided';
ALTER TABLE "MeetingNote" DROP CONSTRAINT IF EXISTS "MeetingNote_pressPlan_check";
ALTER TABLE "MeetingNote" ADD CONSTRAINT "MeetingNote_pressPlan_check" CHECK ("pressPlan" IN ('planned', 'none', 'undecided'));
