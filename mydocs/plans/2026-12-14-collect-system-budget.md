---
kind: decision
status: active
canonical: mydocs/plans/2026-12-04-omnis-core-collect.md
last_verified: 2026-12-14
---

# 글분류 시스템 한도 — 글마다 처리 비용을 사람 몫에서 뺀다

정우창 지시(2026-12-14 밤, 머지까지 승인). 옴니스 코어 글마다 처리(OMNIS_COLLECT)의 AI 비용이
글쓴이의 하루 상한에 들어가 있었다(수집 설계의 사용자 결정 3). 글을 많이 쓰는 사람의 AI 한도를 분류가 깎는다.

## 정한 것

| 무엇 | 결정 | 까닭 |
|---|---|---|
| 비용의 주인 | 시스템 몫 — AiUsage feature `classify.collect`, `userId` 없음 | 사람의 하루 · 월 상한과 「내 AI 사용량」 에 잡히지 않는다. 회사 월 누적에는 그대로 들어간다(사람 없음 줄) |
| 상한 | 글분류 시스템 월 상한 `ai_budget.collectMonthlyKrw`, 기본 5,000원(env `OMNIS_AI_COLLECT_MONTHLY_KRW`) | 예상은 월 수백 원(실제 14일 재현 보고서). 기존 설정 저장소(AppSetting `ai_budget`)를 그대로 써서 새 표 · 마이그레이션이 없다 |
| 새벽 분류와 묶을지 | 묶지 않는다 — 상한은 글마다 처리 누적만 센다 | 새벽 분류는 이미 회사 몫(회사 월 상한 안)이고, 상한을 넘긴 글을 받는 쪽이다. 같은 상한에 묶으면 넘친 글을 받을 곳이 없다 |
| 넘으면 | 글마다 처리는 「시스템 상한」 으로 건너뛰고 실행 기록을 만들지 않는다 → 새벽 분류가 그 글을 받는다 | 지금 「글쓴이 상한」 과 같은 길 |
| 기록 | 실행 기록(제목의 원 · metadata.costKrw)은 그대로. 하루 요약(recordClassifyDay)은 feature 가 `classify` 로 시작하는 것을 모두 센다 | 12/21 dry 보고(collect-dry-check.mts)는 실행 기록을 읽는다 |
| 보고 · 바꾸기 | 관리자 화면 마이 › AI 비용 상한의 「글분류 시스템 월 상한」 칸(이번 달 글마다 · 새벽 사용 함께), MCP `ai_budget`(보기) · `set_ai_budget collect_monthly_krw`(바꾸기) | ux 규칙 · 도구 누락 금지 |

## 단계

1. 규칙(순수) — `collectMonthlyKrw` · `collectBudgetOpen` · `COLLECT_FEATURE` + 단위 시험(거부 사례 포함)
2. DB — `classifySpend`(이번 달 글마다 · 새벽), 글마다 처리의 상한 · caller(feature) 교체, 하루 요약
3. 저장 API · 관리자 화면 · MCP 두 도구
4. e2e — 비용 기록 모양(fetch 만 흉내 · callGemini 기록은 실제), 상한 도달 시 건너뜀 · 새벽이 받음, 화면 · MCP
