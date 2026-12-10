-- 인턴 역할 · 초대 링크 · 업무 위계 (설계: omnis-reports/intern-role-design-261209.md)
-- 되돌리기: prisma/rollbacks/20261210180000_intern_role_task_tree.down.sql

-- 역할에 인턴
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'INTERN';

-- 끝나는 날
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "accessUntil" TIMESTAMP(3);

-- 업무 위계 — 기존 업무는 모두 상위 없음(NULL) 그대로
ALTER TABLE "Task" ADD COLUMN IF NOT EXISTS "parentTaskId" TEXT;
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentTaskId_not_self_check" CHECK ("parentTaskId" IS NULL OR "parentTaskId" <> "id");
CREATE INDEX "Task_parentTaskId_idx" ON "Task"("parentTaskId");
ALTER TABLE "Task" ADD CONSTRAINT "Task_parentTaskId_fkey" FOREIGN KEY ("parentTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 인턴에게 따로 연 것
CREATE TABLE "InternGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    CONSTRAINT "InternGrant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InternGrant_kind_check" CHECK ("kind" IN ('knowledge_card', 'category', 'nas_folder', 'task', 'room'))
);
CREATE INDEX "InternGrant_userId_kind_idx" ON "InternGrant"("userId", "kind");
CREATE INDEX "InternGrant_kind_target_idx" ON "InternGrant"("kind", "target");
-- 사람을 지우면 그 사람 몫 grant 도 지운다(SET NULL 이면 「인턴 전체」로 넓어진다)
ALTER TABLE "InternGrant" ADD CONSTRAINT "InternGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 초대 링크
CREATE TABLE "InviteLink" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InviteLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InviteLink_tokenHash_key" ON "InviteLink"("tokenHash");
CREATE UNIQUE INDEX "InviteLink_userId_key" ON "InviteLink"("userId");
ALTER TABLE "InviteLink" ADD CONSTRAINT "InviteLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
