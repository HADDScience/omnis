---
kind: decision
status: active
canonical: lib/flags.ts
last_verified: 2026-12-04
---

# 기능 스위치를 재배포 없이 — remote config (2026-12-04)

작업지시자 요청(2026-12-04). 지금 기능 스위치는 환경변수라 바꿀 때마다 재배포가 필요하다.

## 목표

- 기능 스위치를 `AppSetting`(이미 있는 표, 마이그레이션 없음)에서 읽는다.
- 값 순서: **관리자 설정 → 지금 환경변수 → 기본값(지금 동작)**. 아무것도 없으면 지금과 같다.
- 30초 캐시로 요청마다 DB를 읽지 않는다. 저장한 서버는 바로, 다른 서버는 30초 안에 따라온다.
- 관리자 화면(`/admin/flags`) · 앱 AI · MCP(`get_flags` 읽기, `set_flag` 쓰기 — 관리자만, confirm)가 같은 함수를 부른다.
- 바꿀 때마다 `ActivityLog`(`flag.changed`)에 누가 무엇을 바꿨는지 남긴다.

## 옮긴 것

| 키 | 값 | 기본 | 읽는 곳 |
|---|---|---|---|
| `OMNIS_PROACTIVE` | off · on | off | `lib/proactive/config.ts`(이제 async) |
| `OMNIS_CLASSIFY` | off · dry · on | off | `runClassify` · 크론 daily |
| `OMNIS_CLASSIFY_SOURCES` | company · company,omnis | company | `classifyConfig` |
| `OMNIS_COLLECT` | off · dry · on | off | 글 쓰기 라우트 셋 · `collectMessage` |
| `CARD_AUTO_APPLY` | auto · on · off | auto | `shouldAutoApply` |
| 사람 대상 `proactive.users` | 사람 id 목록 | 없음 | 그대로(키 유지) |
| 사람 대상 `ai_survey.users` | 사람 id 목록 · 전원 | 환경변수 `AI_SURVEY_ALLOW_USER_IDS` | `surveyAllowedNow` |

## 옮기지 않은 것

- `NEXT_PUBLIC_*`(`LARGE_UPLOAD` · `UI_METRICS` · `IS_DEMO` · `E2E_ATTACH`): 빌드 때 브라우저 코드에 박힌다.
- `LARGE_UPLOAD_ENABLED`: 서버 반쪽만 옮기면 브라우저 반쪽(`NEXT_PUBLIC_LARGE_UPLOAD`)과 어긋난다.
- `OMNIS_ASK_MODE`: 실험용 모드라 「off」가 없다.
- `PUSH_DRY_RUN` · `HR_PURGE_DRY_RUN`: 시험 · 운영 점검용이다.
- 모델 이름 · 숫자 설정(`OMNIS_CLASSIFY_*_MODEL` · `_DAILY_PROPOSALS` …): 스위치가 아니다.

## 설계

- `lib/flags-rules.ts`(순수): 정의 · 값 고르기. 쓰는 쪽 파서는 그대로 두고, 고른 값을 입힌 env(`flagEnv()`)를 넘긴다.
  그래서 `classifyConfig` · `collectMode` · `surveyAllowed` 의 규칙이 바뀌지 않는다. 단위 시험이 「환경변수 값마다 옮기기 전과 같은 결과」를 지킨다.
- `lib/flags.ts`: AppSetting 한 번에 읽기(`findMany`) · 30초 캐시 · 읽기 실패 시 환경변수만으로 · `setFlag` · `setPeople`(활동 기록).
- 저장값을 지우면(화면의 「환경변수」/「기본값」, 도구 `reset`) 환경변수 · 기본값으로 돌아간다.

## 달라지는 것

- `OMNIS_PROACTIVE` 가 off 여도 아침 크론이 AppSetting 한 줄을 읽는다. 그래서 하루 한 번 Neon 이 깬다. 관리자 설정으로 켤 수 있으려면 읽어야 한다.
- 설문 대상 확인이 async 가 됐다(30초 캐시).

## 단계

1. flags-rules · flags + 단위 시험
2. 읽는 곳 옮기기
3. 관리자 화면 · API
4. 도구(get_flags · set_flag)
5. verify · 단위 · e2e(admin-flags · admin-page) · build
6. PR3(#337) 위로 쌓아 PR. 머지 · 배포 · 운영 쓰기 · 환경변수 변경은 하지 않는다.
