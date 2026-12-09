-- 회의록(2026-12-09, M1) — 새 표 하나와 옴니스 코어 변경 트리거만 더한다. 기존 표의 칸은 바꾸지 않는다.
-- 설계: omnis-reports/meeting-notes-form-design-261209.md §3-3. 유형 meeting(lib/objects/types/meeting.ts)으로 등록한다.
-- 트리거 함수 omnis_capture_change() 는 P4(20261127235000_object_change)가 만든 것을 그대로 쓴다.
-- 이름은 처음부터 최종 이름이다 — push 뒤에 바꾸지 않는다(데모 미리보기가 적용한다).
-- 되돌리기: prisma/rollbacks/20261209120000_meeting_note.down.sql
SET lock_timeout = '5s';

CREATE TABLE "MeetingNote" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "taskId" TEXT,
    "authorId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "place" TEXT,
    "orgText" TEXT,
    "attendees" JSONB NOT NULL DEFAULT '[]',
    "agenda" JSONB NOT NULL DEFAULT '[]',
    "takeaways" TEXT,
    "visibility" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MeetingNote_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MeetingNote_kind_check" CHECK ("kind" IN ('internal', 'external_meeting', 'event', 'consult')),
    CONSTRAINT "MeetingNote_visibility_check" CHECK ("visibility" = 'internal' OR "visibility" ~ '^room:[A-Za-z0-9_-]{1,64}$')
);

CREATE UNIQUE INDEX "MeetingNote_messageId_key" ON "MeetingNote"("messageId");
CREATE INDEX "MeetingNote_roomId_startsAt_idx" ON "MeetingNote"("roomId", "startsAt");
CREATE INDEX "MeetingNote_authorId_startsAt_idx" ON "MeetingNote"("authorId", "startsAt");
CREATE INDEX "MeetingNote_taskId_idx" ON "MeetingNote"("taskId");

ALTER TABLE "MeetingNote" ADD CONSTRAINT "MeetingNote_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MeetingNote" ADD CONSTRAINT "MeetingNote_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 등록 유형의 표에는 P4 와 같은 트리거가 걸려 있어야 한다(lib/objects/change.test.ts 가 대조한다)
DROP TRIGGER IF EXISTS "omnis_capture_change" ON "MeetingNote";
CREATE TRIGGER "omnis_capture_change" AFTER INSERT OR UPDATE OR DELETE ON "MeetingNote"
  FOR EACH ROW EXECUTE FUNCTION omnis_capture_change();
