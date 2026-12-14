---
kind: snapshot
status: active
canonical: mydocs/plans/2026-12-14-collect-relate-jev.md
last_verified: 2026-12-14
---

# 관계 가리기 Jev — 검증 (2026-12-14)

## 돌린 것

```
pnpm run verify                 → 오류 0 (경고 37, 기존)
pnpm run test:unit              → tests 1686 · pass 1686 · fail 0
node scripts/e2e-local.mjs tests/feature/collect-relate-jev.spec.ts tests/feature/collect-relate.spec.ts tests/feature/collect-message.spec.ts --project=feature
  ✓ collect-relate-jev — on · Jev 성공: 고침, 앞 제안 대체, 제목 「Jev 1」
  ✓ collect-relate-jev — on · Jev 실패 → Gemini: 같은 결과, 제목 「Gemini 되돌림 1」, fallback 「시간 초과」
  ✓ collect-relate-jev — dry: compare 나란히, 제안 없음, AiUsage classify.collect · 사람 없음 · typesafe
  ✓ collect-relate (기존 2건) · collect-message (기존 4건)
  9 passed (1.0m)
```

## Gateway 실측

- 키 확인: 모델 목록 200, 데이터 없는 시험 질문 1건(ZDR) 정상
- 관계 질문 모양(S/F/N) 3건 — 지어낸 문장, 운영 데이터 아님: 고침 1 · 새것 2, 건당 약 0.04원, 0.4~1.0초
- 12/3 이어 붙이기 입력(가린 items_m.json, K5)을 Gateway 로 다시 돌려 12/3 직접 호출과 견줌 — 결과는 omnis-reports 에

## 다른 고르기 단계 (바꾸지 않음)

| 단계 | 곳 | 지금 모델 |
|---|---|---|
| 채팅 멘션 의도 가르기(완료 · 보류 · 체크리스트 …) | `lib/ai.ts` `classifyMention` | Gemini |
| 업무 대화에 지식 카드감이 있나 | `lib/ai.ts` `detectKnowledge` | Gemini lite |
| 대화 → 연혁 제안 등급 · 종류 | `lib/record-proposals.ts` | Gemini |
| 글마다 처리 사실 고르기(pick) | `lib/objects/classify/prompts.ts` `pickPrompt` | Gemini lite |

메시지 → 업무 이어 붙이기(C4, `OMNIS_COLLECT_ATTACH`)는 운영 코드에 아직 없다.
