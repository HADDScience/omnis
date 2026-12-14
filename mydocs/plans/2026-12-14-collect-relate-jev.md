---
kind: decision
status: active
canonical: mydocs/plans/2026-12-04-omnis-core-collect.md
last_verified: 2026-12-14
---

# 관계 가리기를 Jev 로 — Vercel AI Gateway · ZDR

정우창 지시(2026-12-14 밤 「제브로 바꿔줘」, 키 생성 · 운영 env · 머지 승인 포함).
근거: 12/3 이어 붙이기 실험 「Jev 추가」(test 정확도 88.0% 대 Gemini 82.6%, ECE 0.025), 수집 설계 2판 §A-4 ①(Gateway + 요청마다 ZDR).

## 정한 것

| 항목 | 값 |
|---|---|
| 바꾼 단계 | 글마다 처리의 관계 가리기(C3) 하나. 사실 뽑기 · 칸 채우기는 Gemini 그대로(Jev 는 고르기만 한다) |
| 스위치 | `OMNIS_COLLECT_RELATE` = `jev`(기본) · `gemini` · `off`. 모르는 값은 `jev` |
| 길 | `https://ai-gateway.vercel.sh/typesafe/v1/systemone` 만. TypeSafe 직접 호출은 운영 코드에 없다 |
| 모델 | `typesafe-ai/jev-1.14.0` 고정. 별칭 `jev` 는 버전이 바뀌어 쓰지 않는다 |
| 보관 | 요청마다 `providerOptions.gateway.zeroDataRetention: true` |
| 키 | `AI_GATEWAY_API_KEY` — HADD Science 팀(hadd-science) 키 `omnis-jev`, 1년, 월 5달러 한도. Production · Preview, Secret |
| 질문 | 고르기 하나: `S1…Sn` 같음 · `F1…Fn` 고침 · `N` 새것(마지막). 지시문은 Gemini 와 같은 `RELATE_INSTRUCTIONS` |
| 되돌림 | 키 없음 · HTTP 오류 · 8초 초과 · 답 해석 실패면 그 건만 Gemini. 표본 `relation.engine` · `fallback`, 제목 「Jev n (Gemini 되돌림 m)」 |
| dry | Jev · Gemini 둘 다 부르고 판정은 Jev. 표본 `relation.compare = { jev, gemini, same }`, 합계 `relateJev.compared · agreed` |
| on | Jev 만 |
| 비용 | AiUsage vendor `typesafe` · feature `classify.collect` · userId 없음 → 글분류 시스템 월 상한. 실행 기록 `costKrw.relate` · 제목의 원에 포함 |

`N` 을 쓴 까닭: 「0」 같은 정수 키는 JS 객체가 맨 앞으로 올려 「새것을 마지막에」 둘 수 없다.

## 하지 않은 것

- 메시지 → 업무 이어 붙이기 같은 다른 고르기 단계는 바꾸지 않았다(목록은 작업 문서)
- 설계 2판 §C 의 「Jev · Gemini · 임베딩에 같은 가린 글을 보낸다」 는 아직 없다. 지금 글마다 처리는 Gemini 에도 가리지 않은 글을 보낸다. Jev 는 ZDR 길로만 보낸다
