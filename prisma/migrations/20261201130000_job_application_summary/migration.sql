-- 지원자 AI 요약 (2026-12-01) — lib/hr/summary. 새 표 하나만 만든다.
-- 다시 돌려도 같은 결과가 되게 쓴다(데모 미리보기가 먼저 적용할 수 있다 — migration-traps.md).
CREATE TABLE IF NOT EXISTS "JobApplicationSummary" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "track" TEXT,
    "trackReason" TEXT NOT NULL DEFAULT '',
    "questions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sources" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "JobApplicationSummary_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "JobApplicationSummary_applicationId_key" ON "JobApplicationSummary"("applicationId");
DO $$ BEGIN
  ALTER TABLE "JobApplicationSummary" ADD CONSTRAINT "JobApplicationSummary_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "JobApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
