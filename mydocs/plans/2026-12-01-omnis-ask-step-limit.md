---
kind: decision
status: active
canonical: mydocs/plans/2026-12-01-omnis-ask-step-limit.md
last_verified: 2026-12-01
---

# 옴니스 질문 · 에이전트 — 단계 수 상한을 걷고, 한도에 닿아도 찾은 결과로 답하기 (2026-12-01)

작업지시: 2026-12-01 사용자 지시(지휘 세션 전달). 이 지시가 계획 승인이다.

## 문제

- 오른쪽 패널 질문(`lib/omnis-ask.ts` askOmnisRoute)이 `maxSteps: 6` 으로 도구 루프를 불렀다.
  - `lib/ai.ts` runGeminiToolLoop 는 6단계 안에 답이 안 나오면 `text: ""` 로 도구 결과를 버렸다.
  - 그러면 패널은 「질문을 더 구체적으로 바꿔 주세요」 로 답했다. 찾은 것이 있어도 사용자는 아무것도 받지 못했다.
- 옴니스 1:1 에이전트(`lib/agent`)도 같은 꼴이었다.
  - 턴 상한(`OMNIS_AGENT_MAX_TURNS`, 기본 12)에 걸리면 stopWhen 이 모델을 더 부르지 않았다.
  - 마지막 단계가 도구 호출이라 글이 비었고, 「범위를 좁혀 다시 요청해 주세요」 만 남았다.

## 방향

1. **단계 수로 자르지 않는다**(Claude Code 기본과 같다). 대신 실제 제약에 닿기 직전에 멈춘다.
   - 패널·방 질문: 라우트 시간(maxDuration), 모델 컨텍스트 창, AI 일일 한도.
   - 에이전트: 실행 비용 상한(원), 컨텍스트 창. 에이전트는 Workflow 단계마다 따로 도니 라우트 시간 제약이 없다.
2. **멈출 때 버리지 않는다.** 도구를 끈 마무리 호출을 한 번 더 해, 그때까지 찾은 결과로 답하게 한다. 못 찾은 항목은 「못 찾음」 으로 적게 한다.
   - 마무리 호출조차 못 하면(시간·예산이 그만큼도 안 남음) 찾은 도구 결과를 그대로 묶어 돌려준다.
3. 「직전」 의 기준: 다음 단계와 마무리 호출을 **둘 다** 할 몫이 남아 있지 않으면 지금 마무리한다.

## 단계

1. `lib/tool-loop-guard.ts`: 순수 함수로 판정한다(시간 · 컨텍스트 · 타임아웃 · 마무리 지시 · 모델 없이 묶기) → 확인: 단위 시험.
2. `lib/ai.ts` runGeminiToolLoop: maxSteps 를 걷어낸다. deadlineAt · contextTokens 를 받고, 예산은 GeminiQuotaError 로 미리 본다. 마무리 호출은 `functionCallingConfig.mode = "NONE"` 이다. 결과에 `wrappedUp` 을 둔다 → 확인: 타입 검사.
3. `lib/omnis-ask.ts`:
   - 시간 예산을 넘긴다(패널 100초. 라우트 maxDuration 120 을 명시했다. 메신저 방 45초, 라우트 60초).
   - 「구체적으로」 문구를 걷어낸다.
   - meta 에 wrappedUp 을 남긴다.
4. `lib/agent`:
   - 턴 상한을 걷어낸다(AgentLimits = maxKrw + contextTokens).
   - prepareStep 이 상한 직전에 `toolChoice: "none"` 과 마무리 지시를 넣는다. stopWhen 은 이미 넘었을 때의 마지막 안전장치로만 남긴다.
   - 프롬프트의 「N번 안쪽」 을 걷어낸다 → 확인: 단위 시험.
5. 검증: 타입 검사 · 린트 · 단위 시험 · 빌드. e2e · dev 서버는 돌리지 않는다(지시).
