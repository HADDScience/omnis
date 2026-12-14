---
kind: decision
status: active
canonical: lib/flags.ts
last_verified: 2026-12-04
---

# 기능 스위치를 재배포 없이 — remote config (2026-12-04)

작업지시자 요청(2026-12-04). 지금 기능 스위치는 환경변수라 바꿀 때마다 재배포가 필요하다.

## 목표

- 기능 스위치를 **Vercel Global Config** 에서 읽는다. 스토어는 회사 팀(hadd-science)의 `omnis-switch` —
  점검 스위치(`maintenance`)와 같은 스토어다. 항목은 `flags`(키: 값 | null) · `flag_people`(대상: id 배열 | null).
  처음에는 AppSetting 으로 만들었다가 작업지시자 지시(12/4)로 바꿨다. DB 가 아니라서 Neon 을 깨우지 않는다.
- 값 순서: **Global Config → 지금 환경변수 → 기본값(지금 동작)**. null · 연결 없음 · 읽기 실패 · 1.5초 초과면 다음으로 간다.
- 30초 캐시. 저장한 서버는 바로(쓴 값을 15초 덮어 둔다 — 전파 최대 10초), 다른 서버는 약 40초 안에 따라온다.
- 쓰기는 Vercel REST(`PATCH /v1/global-config/{id}/items?teamId=hadd-science`) — 환경변수 `VERCEL_FLAGS_TOKEN`
  (회사 팀 범위 토큰, Production 에만)이 있을 때만. 없으면 화면은 읽기만 되고 바꾸는 단추가 없다. API 는 409, `set_flag` 는 거절.
- 관리자 화면(`/admin/flags`) · 앱 AI · MCP(`get_flags` 읽기, `set_flag` 쓰기 — 관리자만, confirm)가 같은 함수를 부른다.
- 바꿀 때마다 `ActivityLog`(`flag.changed`)에 누가 무엇을 바꿨는지 남긴다.

## 옮긴 것

| 키 | 값 | 기본 | 읽는 곳 |
|---|---|---|---|
| `OMNIS_PROACTIVE` | off · on | off | `lib/proactive/config.ts`(이제 async) |
| `OMNIS_CLASSIFY` | off · dry · on | off | `runClassify` · 크론 daily |
| `OMNIS_CLASSIFY_SOURCES` | company · company,omnis | company | `classifyConfig` |
| `OMNIS_COLLECT` | off · dry · on | off | 글 쓰기 라우트 셋 · `collectMessage` |
| `OMNIS_COLLECT_RELATE` | jev · gemini · off | jev(12/14 전엔 gemini) | `collectMessage`(C3 #338 에서 생김, Jev 는 12/14) |
| `CARD_AUTO_APPLY` | auto · on · off | auto | `shouldAutoApply` |
| 사람 대상 `proactive.users` | 사람 id 목록 | 없음 | `proactiveUsers`(PR3 의 AppSetting 키에서 옮김) |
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
- `lib/flags.ts`: `@vercel/global-config` `getAll([flags, flag_people])` · 30초 캐시 · 읽기 실패 시 환경변수만으로 · `setFlag` · `setPeople`(REST · 활동 기록 `flag.changed`, entity `GlobalConfig`).
  쓸 때는 그 항목을 REST 로 바로 읽어 한 칸만 바꾼 뒤 통째로 upsert 한다(다른 칸을 덮지 않게).
- 시험: 단위는 읽기 함수 주입(`setFlagsReader`). e2e 는 가짜 서버 `scripts/e2e-fake-global-config.mjs`(:5807)를 `GLOBAL_CONFIG` · `FLAGS_VERCEL_API` 로 가리킨다.
- 저장값을 지우면(화면의 「환경변수」/「기본값」, 도구 `reset`) 환경변수 · 기본값으로 돌아간다.

## 달라지는 것

- 스위치를 읽는 곳마다 Global Config 읽기가 생긴다(인스턴스당 30초에 한 번). 점검 스위치와 같은 스토어 · 같은 읽기 한도를 나눠 쓴다.
- `scripts/maintenance.sh` 의 기본 범위를 hadd-science 로 바꿨다(스토어가 회사 팀에 있어 `VERCEL_SCOPE` 없이는 못 찾았다).
- 설문 대상 확인이 async 가 됐다(30초 캐시).

## 단계

1. flags-rules · flags + 단위 시험
2. 읽는 곳 옮기기
3. 관리자 화면 · API
4. 도구(get_flags · set_flag)
5. verify · 단위 · e2e(admin-flags · admin-page) · build
6. PR3(#337) 위로 쌓아 PR. 머지 · 배포는 하지 않는다. 운영 스토어에는 `flags` · `flag_people`(전부 null = 지금 동작)만 넣었다(12/4 승인).
7. 켜기: 사용자가 쓰기 토큰을 만들어 `VERCEL_FLAGS_TOKEN` 에 넣는다(보고서 「토큰」 절). 넣기 전에는 읽기만 된다.
