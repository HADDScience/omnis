-- 알림 기기 우선순위(2026-12-24) — 열 추가와 새 표만. 기존 행은 그대로 두고 백필(scripts/backfill-push-devices.ts)이 채운다.
ALTER TABLE "PushSubscription" ADD COLUMN "deviceKind" TEXT;
ALTER TABLE "PushSubscription" ADD COLUMN "deviceName" TEXT;
ALTER TABLE "PushSubscription" ADD COLUMN "rank" INTEGER;
ALTER TABLE "PushSubscription" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "PushSubscription" ADD COLUMN "lastUsedAt" TIMESTAMP(3);
ALTER TABLE "PushSubscription" ADD COLUMN "lastSuccessAt" TIMESTAMP(3);
ALTER TABLE "PushSubscription" ADD COLUMN "lastFailureAt" TIMESTAMP(3);
ALTER TABLE "PushSubscription" ADD COLUMN "lastFailureReason" TEXT;
ALTER TABLE "PushSubscription" ADD COLUMN "lastReceivedAt" TIMESTAMP(3);

CREATE TABLE "PushSubscriptionRemoval" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceKind" TEXT,
    "deviceName" TEXT,
    "endpointHost" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "subscribedAt" TIMESTAMP(3) NOT NULL,
    "removedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushSubscriptionRemoval_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PushSubscriptionRemoval_userId_removedAt_idx" ON "PushSubscriptionRemoval"("userId", "removedAt");

ALTER TABLE "PushSubscriptionRemoval" ADD CONSTRAINT "PushSubscriptionRemoval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
