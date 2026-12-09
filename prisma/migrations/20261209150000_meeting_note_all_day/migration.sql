-- 회의록 종일(2026-12-09, M1 폰 피드백) — 「언제」 단계의 「시간」 스위치를 끄면(기본) 시각 없이 날짜만 남긴다.
-- 그때 startsAt 은 그날 서울 자정, endsAt 은 비운다. 칸 하나를 더할 뿐 기존 행은 바꾸지 않는다(기본값 false).
-- 앞 마이그레이션(20261209120000_meeting_note)은 데모 미리보기에 이미 적용됐으니 고치지 않고 새로 더한다.
-- 되돌리기: prisma/rollbacks/20261209150000_meeting_note_all_day.down.sql
SET lock_timeout = '5s';

ALTER TABLE "MeetingNote" ADD COLUMN IF NOT EXISTS "allDay" BOOLEAN NOT NULL DEFAULT false;
