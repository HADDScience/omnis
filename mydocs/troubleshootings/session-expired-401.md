---
kind: investigation
status: active
canonical: mydocs/troubleshootings/session-expired-401.md
last_verified: 2026-12-14
---

# 세션이 빈 채로 보드를 쓰다 「상태 변경 실패」 만 뜬 문제

2026-12-14 09:41 KST. 운영(omnis.haddscience.com) 업무 보드에서 담당자 필터 · 보드 보기로 카드를
「완료」 열에 끌어 놓았더니 「상태 변경 실패」 토스트가 뜨고 카드가 제자리로 돌아갔다.

## 무엇이 실패했나

보드는 `app/(main)/tasks/tasks-board.tsx` 의 `onDragEnd` 에서 `PATCH /api/tasks/{id}` 에 `{ status }` 를 보낸다.
응답이 실패면 까닭과 상관없이 같은 토스트를 띄웠다.

운영 요청 로그(배포 `dpl_…SX1Urmo`):

```
09:41:15 GET   /tasks                          200   ← 앱을 다시 연 순간
09:41:16 GET   /api/ai-survey/banner           401   인증 필요
09:41:18 GET   /api/notifications              401
09:41:18 GET   /api/workspace-layout           401
09:41:18 POST  /api/push/presence              401
09:41:27 PATCH /api/tasks/75cec04c-…           401   인증 필요   ← 「옴니스 채팅 회의록 입력 양식」, 진행 중 → 완료
09:41:33 ~ 09:42:10  알림 · 레이아웃 API 계속 401, 그 뒤 요청 없음
```

권한 · 상태 값 검증 · 완료 조건 · DB 오류가 아니라 **세션이 서버에서 비어 있었다.** 앱을 연 첫 요청부터 모든 API 가 401 이었다.

## 확인한 것

- 계정: ADMIN · 활성 · 끝나는 날 없음(운영 DB 읽기 전용 확인).
- 배포: 4일 동안 운영 배포가 없었다. 같은 코드에서 12-11 15:57 까지 기록이 정상으로 남았다.
- 쿠키: 프록시가 로그인 화면으로 307 을 보내지 않았다 → 세션 쿠키는 있었다.
- 로그: Auth.js 오류(`[auth][error]`)도 남지 않았다 — 그때는 logger 를 따로 두지 않았다.

## 원인 — 미확정

쿠키는 있는데 `auth()` 가 빈 세션을 돌려준 까닭을 로그만으로 가리지 못했다. 후보:

1. 쿠키를 풀지 못함(JWTSessionError — 비밀 값 · 쿠키 조각 손상 등)
2. jwt 콜백의 계정 읽기가 예외(오래 쉰 뒤 DB 깨우기 등)
3. 앱을 다시 열 때 화면은 메모리의 예전 보드를 보여 주고, 셸의 로그인 이동은 일어나지 않음 — 그래서 401 인 채로 조작이 가능했다

## 이번 조치

- **401 이면 로그인으로**: 셸이 fetch 를 한 번 감싸(`components/layout/session-expiry-watch.tsx`, 규칙은 `lib/session-expiry.ts`)
  앱 API 가 401 이면 `/api/auth/session` 으로 세션이 정말 비었는지 확인한다. 비었으면 「로그인이 만료됐습니다」 뒤
  `callbackUrl` 을 실어 로그인 화면으로 한 번만 보낸다. 인턴이 닫힌 API 에서 받는 401 은 세션이 살아 있어 옮기지 않는다.
  보드는 401 일 때 「상태 변경 실패」 를 따로 띄우지 않는다.
- **인증 로그**: `lib/auth.ts` 에 Auth.js logger(error · warn)를 달고, jwt 콜백의 계정 읽기 예외 · 세션을 끊은 까닭 ·
  session 콜백에서 쿠키는 있는데 세션이 빈 경우를 남긴다. 토큰 · 쿠키 값은 `lib/auth-log.ts` 가 지운다.

## 다음에 같은 일이 나면

Vercel 운영 로그에서 `[auth:error]` · `[auth:jwt]` · `[auth:session]` 을 찾는다. 어느 것이 찍혔는지가 위 후보 1 · 2 를 가른다.
아무것도 없이 401 이면 세션 쿠키 자체가 요청에 실리지 않은 쪽(브라우저 · 도메인)을 본다.
