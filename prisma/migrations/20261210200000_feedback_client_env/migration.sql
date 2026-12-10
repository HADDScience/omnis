-- 기능 요청 · 문의에 보낸 사람의 사용 환경(기기 · OS · 브라우저 · 뷰포트 · 설치 앱 여부 · 앱 커밋)을 함께 남긴다.
-- IP · 위치는 남기지 않는다(lib/client-env.ts 허용 목록). 둘 다 비어도 되는 칸이라 기존 행은 그대로다.
ALTER TABLE "FeatureRequestEntry" ADD COLUMN IF NOT EXISTS "env" JSONB;
ALTER TABLE "AgentStep" ADD COLUMN IF NOT EXISTS "clientEnv" JSONB;
