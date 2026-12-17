-- 업무방에서 처음 쓴 글 표시(전사방 화면에서 뺀다). 기존 글은 false — 옛 글 표시는 따로 승인받아 채운다
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "threadOnly" BOOLEAN NOT NULL DEFAULT false;
