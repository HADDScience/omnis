---
kind: decision
status: active
canonical: mydocs/plans/2026-12-04-omnis-core-collect.md
last_verified: 2026-12-15
---

# 글 분류 새 흐름 — 조각 나누기 · Jev 업무/지식/잡담 · 업무 고르기 · 연결표 · 지식 제안

정우창 승인(2026-12-15 「이대로 구현 진행」, 머지 · 배포까지). 공통 지시는 `~/work/omnis-reports/pipeline-261215/brief.md` 의 C,
설계는 `~/work/omnis-reports/message-routing-flow-261215.md`(§1 흐름 · §2 스위치 · §3 기록 · §4 연결표)다. 여기에는 이번 PR 이 정한 것만 적는다.

## 범위

| 단계 | 어디 | 이번 PR |
|---|---|---|
| 진입 | `lib/objects/classify/route.ts` `routeMessage(messageId, deps)` | 입구(A)가 방별 시간순으로 한 글씩 부른다. 이 PR 은 부르는 곳을 걸지 않는다 |
| 미디어 | deps.describeMedia(B) | 받으면 첨부 설명을 위치 없는 조각으로 더한다 |
| 조각 나누기 | Gemini lite, 원문 대조 | 스위치 `OMNIS_ROUTE_SPLIT`(기본 off) |
| 업무 · 지식 · 잡담 | Jev 한 번에 두 문항(Y/N) | 둘 다 N 이면 잡담 |
| 업무 고르기 | 업무 임베딩 상위 5 + 새 업무 N + 업무 아님 X, Jev | 확률 ≥ 0.9 만 on 에서 연결, 아래는 묻기(기록) |
| 상태 한 줄 · 열린 질문 | 규칙(마지막 글 · 물음 · 부르는 말 · 멘션) | 스위치 `OMNIS_ROUTE_STATE`(기본 off) — 라벨 비교 뒤 켠다 |
| 지식 | Jev 유형 고르기 → record 는 글마다 처리와 같은 pipeline(값 채우기 → Jev 관계 가리기 → 제안) | on 만. 다른 유형은 제안 틀이 없어 기록만 |
| 연결표 | `ChatMessageTask`(마이그레이션, 표만) | 읽는 곳(31개 파일)은 그대로 taskId. 백필은 스크립트(기본 건식) |

## 정한 것

- **쓰기**: `OMNIS_ROUTE` off(기본) · dry(실행 기록 `route-<글 id>` 만) · on(글쓴이가 `route.users` 에 있을 때만 연결 · 제안, 아니면 dry 처럼).
- **비용**: 글분류 시스템 월 상한과 같은 몫(AiUsage feature `classify.collect`). 실행 기록에 Jev · Gemini 원을 따로 남긴다.
- **기록에 넣지 않는 것**: 본문 · 조각 글 · 업무 이름. 조각은 원문 위치, 업무는 id 만.
- **백필**: 마이그레이션은 표만 만든다. 기존 글을 주 연결로 옮기는 일은 `scripts/backfill-message-task-links.ts` — 운영에는 세기만 한다(이번 지시 「데이터 메우기는 dry 기록만」).

## 검증

- 단위: `lib/objects/classify/route-rules.test.ts` — 나누기 대조(고쳐 쓴 조각 · JSON 아님은 거절), 고른 값 해석(범위 밖은 null), 문턱, 부르는 말(여럿이 가진 직함 · 「OO대표님」 은 거절), 열린 질문(7일 · 그 뒤 글 제외), Jev 여러 문항(키 없음 · HTTP 실패 · 한 문항 모양 틀림은 실패)
- 운영 읽기 전용 건식: `scripts/route-dry.ts`(연결이 `default_transaction_read_only=on` 이 아니면 멈춘다)
