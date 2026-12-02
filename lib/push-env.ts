// 웹 푸시를 실제로 보내도 되는 환경인가 — 운영 배포에서만 보낸다.
//
// 2026-12-02: 로컬 next start 가 운영에서 복제한 DB(푸시 구독이 그대로 들어 있다)와 로컬 .env 의 VAPID 키(운영과 같은 키)로
// 옴니스 답 푸시를 보내, 사용자 Mac · iPhone 에 운영에 없는 글의 알림이 떴다. 구독 · 키 둘 중 하나만 있어도 다시 난다.
// 그래서 키가 있어도 운영이 아니면 보내지 않는다. 기록(PUSH_LOG_FILE · dry_run)은 그대로 남는다.
//
//   VERCEL_ENV=production   Vercel 운영 배포 — 보낸다
//   OMNIS_PUSH_ENABLED=1    Vercel 밖에서 운영하는 곳(예: 시놀로지 도커)이 일부러 켤 때만
//   그 밖(로컬 dev · next start · 미리보기 · CI · 복제 DB)   보내지 않는다
// 순수 함수 — 시험: lib/push-env.test.ts

export function pushSendAllowed(env: Record<string, string | undefined> = process.env): boolean {
  if (env.VERCEL_ENV) return env.VERCEL_ENV === "production"
  return env.OMNIS_PUSH_ENABLED === "1"
}
