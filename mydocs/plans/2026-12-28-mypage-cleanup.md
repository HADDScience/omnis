---
kind: decision
status: active
canonical: mydocs/plans/2026-12-28-mypage-cleanup.md
last_verified: 2026-12-28
---

# 마이 정리 — 채용 지원서함은 아카이브로, 설문 입구는 숨김 (2026-12-28)

작업지시자(정우창) 요청: 「채용 지원서함」과 「설문」은 내 정보도 설정도 아니라 마이에 있을 까닭이 없다.

## 결정

| # | 결정 |
|---|---|
| D1 | 지원서함 화면은 `/hr/applications/**` → `/omnis/applications/**`. 아카이브 레이아웃(`app/(main)/omnis/layout.tsx`)의 띠를 그대로 받는다 |
| D2 | 아카이브 하위 탭 「지원서함」(`lib/archive-tabs.ts` key `applications`, `reviewerOnly`). 채용 담당에게만 띠 · 폰 막대 · 시트 · 고정 메뉴에 나온다. 목록 맨 뒤라 저장한 적 없는 사람의 기본 칸은 그대로 |
| D3 | 담당 여부는 `(main)/layout.tsx` 가 `isHrReviewer` 로 읽어 `CurrentUserProvider` 의 `hrReviewer` 로 내린다. 막는 일은 지금처럼 화면(`NotReviewer`) · API(`isHrReviewer`)가 한다. 인턴은 `INTERN_PAGES` 에 없어 그대로 막힌다 |
| D4 | 옛 주소는 `next.config.mjs` `redirects()` 로 새 자리로(307, 영구 아님). 접수 메일 · 알림 · 홈 카드 · 관리자 › 운영 링크는 새 주소로 바꿨다. API(`/api/hr/**`)와 도구 이름은 그대로 |
| D5 | `/omnis/:path*` 옛 주소 rewrite 가 동적 라우트보다 먼저 걸리므로 `/omnis/applications/:path+` 를 제자리로 먼저 보낸다(회의록과 같은 함정) |
| D6 | 설문 입구는 기능 스위치 `AI_SURVEY_ENTRY`(off · on, 기본 off)로 숨긴다. 숨기는 곳: 마이 카드 · 맨 위 안내 띠(banner API 가 show:false) · 사용 안내 장면 · 관리자 › 운영 설문 칸. 라우트 · API · 응답 · 대상(`ai_survey.users`) · 도구(`ai_survey_results`)는 그대로 |
| D7 | CI · 로컬 e2e 는 `AI_SURVEY_ENTRY=on` 으로 돈다(다시 켰을 때의 입구를 시험). 숨김 기본값은 단위 시험(`lib/ai-survey/access.test.ts`) |

## 다시 켜기

관리자 › 기능 스위치(또는 MCP `set_flag`)에서 「AI 활용 설문 — 화면 입구」를 `on`. Global Config 라 재배포 없이 30초 안에 먹는다.
