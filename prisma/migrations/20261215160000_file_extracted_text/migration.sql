-- 첨부 파일 글 캐시 — 분류 파이프라인의 미디어 처리가 뽑은 본문을 다시 열지 않게 둔다. 기존 행은 null(아직 안 뽑음)
ALTER TABLE "File" ADD COLUMN "extractedText" TEXT,
ADD COLUMN "extractedAt" TIMESTAMP(3),
ADD COLUMN "extractedBy" TEXT;
