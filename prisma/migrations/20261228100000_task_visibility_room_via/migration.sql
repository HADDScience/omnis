-- 업무 공개 범위 · 업무방 참여자 길 (2026-12-28) — 열 · 형 추가만. 기존 행은 기본값(PUBLIC · null)
CREATE TYPE "ChatRoomMemberVia" AS ENUM ('INSTRUCTOR', 'ASSIGNEE', 'INVITED', 'POSTED', 'MIGRATED');
CREATE TYPE "TaskVisibility" AS ENUM ('PUBLIC', 'MEMBERS');
ALTER TABLE "ChatRoomMember" ADD COLUMN "via" "ChatRoomMemberVia";
ALTER TABLE "Task" ADD COLUMN "visibility" "TaskVisibility" NOT NULL DEFAULT 'PUBLIC';
