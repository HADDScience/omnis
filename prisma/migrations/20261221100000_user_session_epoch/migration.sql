-- 「다른 기기 모두 로그아웃」 — 세션 세대(lib/session-epoch.ts). 기존 세션은 세대 0 으로 본다
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionEpoch" INTEGER NOT NULL DEFAULT 0;
