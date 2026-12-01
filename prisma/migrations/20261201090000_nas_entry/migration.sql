-- NAS 이름 색인 (2026-12-01) — lib/nas-index.ts. 새 표 하나만 만든다(다른 표는 건드리지 않는다).
-- 다시 돌려도 같은 결과가 되게 쓴다(데모 미리보기가 먼저 적용할 수 있다 — migration-traps.md).
CREATE TABLE IF NOT EXISTS "NasEntry" (
    "path" TEXT NOT NULL,
    "parentPath" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "isDir" BOOLEAN NOT NULL,
    "size" BIGINT,
    "modifiedAt" TIMESTAMP(3),
    "listedAt" TIMESTAMP(3),
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "NasEntry_pkey" PRIMARY KEY ("path")
);
CREATE INDEX IF NOT EXISTS "NasEntry_parentPath_idx" ON "NasEntry"("parentPath");
CREATE INDEX IF NOT EXISTS "NasEntry_isDir_listedAt_idx" ON "NasEntry"("isDir", "listedAt");
