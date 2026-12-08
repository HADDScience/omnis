-- 방별 수집 설정(2026-12-08). null = 기본값(전사방 켬 · 나머지 끔) — 지금 동작 그대로라 기존 행은 채우지 않는다
ALTER TABLE "ChatRoom" ADD COLUMN "collect" BOOLEAN;
