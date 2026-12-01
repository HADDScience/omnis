---
kind: snapshot
status: active
canonical: mydocs/working/2026-12-01-hr-ai-summary.md
last_verified: 2026-12-01
---

# 지원자 AI 요약 · 면접자료 A4 맞춤 — 검증 (2026-12-01)

계획: [plans/2026-12-01-hr-ai-summary.md](../plans/2026-12-01-hr-ai-summary.md). 기준 커밋 origin/main `3cac400`.

## 돌린 것

- `tsc --noEmit` — 오류 0
- `eslint`(전체) — 오류 0, 경고 38(모두 이 변경 밖의 기존 경고)
- `tsx --test "lib/**/*.test.ts"` — tests 1168 · pass 1168 · fail 0
  - 새 시험: `lib/hr/summary.test.ts` 8건(가리기 · 문서 자르기 · 프롬프트 · 출력 검사 · 공고 tracks), `lib/hr/interview-pack.test.ts` +3건(모든 쪽 A4 세로 · A4 맞춤 꼭짓점 · AI 요약 칸)
  - 거부 사례: 공고에 없는 프로젝트 → 추천 비움, 출력에 연락처 · 이메일 → 저장 안 함, JSON 아님 · 빈 요약 → null
- `pnpm run build`(DATABASE_URL 가짜 값) — 성공
- 손 확인: 가로(842×595) · /Rotate 90 · 180 · 270 · 1920×1080 · 300×200 원본을 묶어 pdftoppm 으로 그려 봤다. 모두 A4 세로에 원래 방향 · 비율로 가운데 놓이고 잘린 곳이 없다. 300×200 은 키우지 않았다.

## 돌리지 않은 것

- e2e(사용자 지시). 바뀐 화면: `app/(main)/hr/applications/[id]` 에 「AI 요약」 칸이 생겼다. 기존 e2e `tests/feature/hr-applications.spec.ts` 가 이 화면을 연다 — 칸이 늘었을 뿐 기존 선택자(`data-hr-*`)는 그대로다.
- 실제 모델 호출 · 운영 DB · NAS. 모델 출력 품질은 운영 적용 뒤 이번 면접 지원자 6명으로 손 표(2026-12-01)와 대조해야 한다.
