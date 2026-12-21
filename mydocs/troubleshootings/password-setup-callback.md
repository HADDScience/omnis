---
kind: investigation
status: active
canonical: mydocs/troubleshootings/password-setup-callback.md
last_verified: 2026-12-21
---

# 코드 로그인 뒤 비밀번호를 만들면 언제나 /chat 으로 가서 원래 주소가 끊긴 문제

2026-12-21, PR #412 에서 고쳤다. 로그인 화면의 주 경로를 회사 메일 코드로 바꾸면서
「처음 로그인 → 비밀번호 만들기」 경로를 다시 따라가다 찾았다.

## 증상

로그아웃 상태에서 앱 안 주소를 연다 — 카톡 공지의 설문 링크(`/settings/ai-survey`), 사내 도구에서 넘어온
SSO(`/sso/authorize?…`) 등. 로그인 화면은 그 주소를 `callbackUrl` 에 싣고 뜬다.

- 비밀번호로 로그인하면 `callbackUrl` 로 돌아간다(2026-11-12 핫픽스, `tests/feature/login-return.spec.ts`).
- **로그인 코드로 들어오면** 「새 비밀번호」 화면을 거친 뒤 **언제나 `/chat`** 에 떨어졌다.
  SSO 로 넘어온 사람은 옴니스 채팅에 남겨져 원래 도구로 돌아가지 못했고, 공지 링크를 누른 사람은 링크를 다시 찾아야 했다.

## 원인 — 세 군데에서 돌아갈 곳이 빠졌다

| 자리 | 그때 코드 | 빠진 것 |
|---|---|---|
| 로그인 화면 `app/(auth)/login/page.tsx` `loginWithCode` | `window.location.assign(apiUrl("/account/password"))` | `callbackUrl` 을 넘기지 않았다 |
| 앱 셸 `app/(main)/layout.tsx` | `if (password.mustSet) redirect("/account/password")` | 막 열려던 주소(프록시가 `x-omnis-return-path` 에 실어 둔 값)를 넘기지 않았다 |
| 비밀번호 폼 `components/auth/change-password-form.tsx` | `if (required) { router.push("/chat"); router.refresh() }` | 돌아갈 곳을 받지 않고 `/chat` 으로 고정 |

비밀번호 로그인 쪽만 핫픽스로 `callbackUrl` 을 따르게 했고, 나중에 붙은 코드 로그인 → 비밀번호 만들기 경로는 같은 규칙을 받지 못했다.
`router.push` 는 클라이언트 내비게이션이라, 돌아갈 곳이 라우트 핸들러(`/sso/authorize` 의 302)였어도 따라가지 못했을 것이다.

## 재현 (고치기 전 코드)

1. 시험 DB 에서 본인 비밀번호를 정한 기록이 없는 계정에 웍스 메일 주소를 넣는다(`MAIL_OUTBOX_DIR` 를 켜 메일을 파일로 받는다).
2. 로그아웃 상태로 `/login?callbackUrl=%2Fsettings%2Fprofile` 을 연다.
3. 로그인 코드를 받아 넣는다 → `/account/password` (주소에 돌아갈 곳이 없다).
4. 새 비밀번호를 만든다 → `/chat`. `/settings/profile` 로 가야 맞다.

## 고친 방법

- **돌아갈 곳을 싣는 경로 하나**: `lib/login-return.ts` 에 `passwordSetupPath(returnTo, fromCode)` 를 두고,
  `safeReturnPath` 로 같은 사이트 경로만 받는다(오픈 리다이렉트 규칙은 로그인 화면과 같다).
  - 로그인 화면: 코드 로그인 성공 뒤 `passwordSetupPath(callbackUrl, true)` 로 간다.
  - 앱 셸: `mustSet` 이면 `passwordSetupPath(요청 주소)` 로 보낸다 — 앱 화면으로 우회해도 돌아갈 곳이 남는다.
- **비밀번호 화면** `app/(auth)/account/password/page.tsx` 가 `callbackUrl` 을 읽어 폼에 `returnTo` 로 넘긴다.
  폼은 만든 뒤 `window.location.assign(returnTo ?? "/chat")` — 통째로 옮겨 SSO 의 302 도 따라간다.
- **본인 비밀번호가 있으면 거치지 않는다**: `from=code` 로 왔는데 만들 필요가 없으면(`lib/password-notice.ts` — 가장 최근
  reset · changed 가 `changed`) 화면이 곧바로 돌아갈 곳으로 넘긴다(`components/auth/return-now.tsx`).

## 확인한 시험

- `tests/feature/login-code.spec.ts`
  - 1번 「본인 비밀번호가 없으면 — 코드로 들어와 비밀번호를 만들고 callbackUrl 로 돌아간다」: `/login?callbackUrl=%2Fsettings%2Fprofile`
    → 코드 → 비밀번호 화면(「나중에」 없음) → `/chat` 으로 우회해도 `/account/password?callbackUrl=%2Fchat` → 만든 뒤 `/settings/profile`
  - 2번 「본인 비밀번호가 있으면 — 코드로 들어와도 비밀번호 화면 없이 callbackUrl 로」
- `lib/login-return.test.ts` — `passwordSetupPath` 가 돌아갈 곳을 싣고, `//evil.com` · `/login…` 은 싣지 않는다
- `lib/password-notice.test.ts` — 코드 로그인 뒤 비밀번호를 만들게 하는 조건 4건
- CI(#412): e2e 게이트 새 실패 0

## 같이 막은 것 — 코드 로그인의 끝나는 날(accessUntil)

비밀번호 로그인 · 소셜 로그인 · 기존 세션은 끝나는 날이 지난 계정(인턴 기간 끝)을 막는데,
로그인 코드 `authorize`(`lib/auth.ts`, provider `login-code`)는 `isActive` · 시험 계정만 보고(`lib/login-code-server.ts` `findLoginUser`)
`accessUntil` 을 보지 않았다. 코드가 맞으면 로그인은 되고, 다음 요청에서 jwt 콜백이 세션을 끊는 모양이었다.

이제 코드가 맞아도 `accessExpired(accessUntil)` 이면 다른 실패와 같은 모양으로 막고 실패 횟수에 센다 —
계정이 있는지 · 기간이 끝났는지 드러나지 않는다.

## 다음에 같은 일을 막으려면

로그인 뒤 사람을 옮기는 자리를 새로 만들면 `/chat` 을 직접 쓰지 말고 `callbackUrl` 을 받아 `safeReturnPath` 를 거친다.
돌아갈 곳이 라우트 핸들러일 수 있으니(`/sso/authorize`) `router.push` 대신 `window.location.assign` 을 쓴다.
