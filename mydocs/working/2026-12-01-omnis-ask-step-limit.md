---
kind: snapshot
status: active
canonical: mydocs/plans/2026-12-01-omnis-ask-step-limit.md
last_verified: 2026-12-01
---

# 옴니스 질문 · 에이전트 단계 상한 — 검증 (2026-12-01)

워크트리 `~/work/omnis-ask-steps`(origin/main 3cac400 기준). e2e · dev 서버는 지시에 따라 돌리지 않았다.

| 게이트 | 결과 |
|---|---|
| `pnpm run typecheck` | 통과(출력 없음) |
| `pnpm run lint` | 오류 0, 경고 38. 경고는 모두 이번에 바꾸지 않은 파일에 있다. 바꾼 파일만 eslint 로 돌리면 경고도 0 이다 |
| `pnpm run test:unit` | tests 1169 · pass 1169 · fail 0 |
| 새 · 바꾼 시험 | `lib/tool-loop-guard.test.ts` 9건, `lib/agent/limits.test.ts`(턴으로 안 멈춤 · 마무리 시점 · 앞 구간 원 · 컨텍스트 85% · 마무리 지시), `lib/agent/prompt.test.ts` |
| `pnpm run build` | 통과(Compiled with warnings, 정적 페이지 171/171). 랜딩 숫자 세기의 PrismaClientInitializationError 로그는 가짜 DATABASE_URL 로 빌드해서 난 것이다. 코드가 잡아 넘긴다 |

시험하지 못한 것:
- 실제 Gemini · OpenAI 호출로 한도에 닿는 장면. 단위 시험은 판정 함수만 본다.
- runGeminiToolLoop 와 WorkflowAgent 안에서의 흐름은 타입 검사와 빌드로만 확인했다.
