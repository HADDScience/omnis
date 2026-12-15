-- 메일 읽음 표시 — 웍스 IMAP 의 \Seen. 이미 받아 둔 메일은 false 로 들어가고, 배포 뒤 첫 가져오기가 FLAGS 만 다시 읽어 맞춘다(본문은 다시 받지 않는다)
ALTER TABLE "MailMessage" ADD COLUMN "seen" BOOLEAN NOT NULL DEFAULT false;
