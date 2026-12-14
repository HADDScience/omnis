-- CreateTable
CREATE TABLE "MailAccount" (
    "userId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncAt" TIMESTAMP(3),
    "syncState" JSONB,
    CONSTRAINT "MailAccount_pkey" PRIMARY KEY ("userId")
);
-- CreateTable
CREATE TABLE "MailMessage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "folder" TEXT NOT NULL,
    "uidValidity" TEXT NOT NULL,
    "uid" INTEGER NOT NULL,
    "messageId" TEXT,
    "inReplyTo" TEXT,
    "references" TEXT[],
    "subject" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "fromName" TEXT,
    "to" JSONB NOT NULL,
    "cc" JSONB NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "text" TEXT NOT NULL,
    "html" TEXT,
    "attachments" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailMessage_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "MailMessage_userId_date_idx" ON "MailMessage"("userId", "date");
-- CreateIndex
CREATE UNIQUE INDEX "MailMessage_userId_folder_uidValidity_uid_key" ON "MailMessage"("userId", "folder", "uidValidity", "uid");
