---
kind: canonical
status: active
canonical: mydocs/tech/auth-architecture.md
last_verified: 2026-12-14
---

# 사내 도구 인증 구조

**한 줄:** Omnis 자체계정이 유일한 앵커이고, Omnis 가 다른 도구에 짧은 수명의
서명 토큰을 발급한다.

## 배치

| 도구 | 배포 | 오리진 |
|---|---|---|
| Omnis (업무관리) | Vercel | `https://omnis-hadd.vercel.app` |
| Hub (런처) | GitHub Pages · 정적 | `https://haddscience.github.io/hub/` |
| ip-platform | GitHub Pages · 정적 | `https://haddscience.github.io/ip-platform/` |
| 홈페이지 관리 (`/admin`) | Vercel(haddscience) · 정적 export. github.io 와 Synology 에도 같은 번들 | `https://haddscience.vercel.app/admin/` · `https://haddscience.github.io/admin/` · `https://haddscience.com/admin/` |

Hub 와 ip-platform 은 같은 오리진, Omnis 는 다른 오리진이다. 이 사실이 구조 전체를 정한다.

홈페이지 관리 화면은 로그인만이 아니라 **기사 저장**도 Omnis 에 기댄다. 기사는 `WebsitePost`,
사진은 NAS(`website/…`)에 있고, `/api/website/*` 가 SSO 세션(`lib/website-auth.ts`)으로 쓰기를
지킨다. 읽기(목록·한 건·사진)는 공개다 — 사이트가 서버 렌더로 읽는다.
같은 번들이 여러 오리진에 올라가므로 앱 id 가 오리진마다 있고(`website-admin-vercel` ·
`website-admin` · `website-admin-com`), 클라이언트가 자기 오리진을 보고 고른다. 한 도메인
(haddscience.vercel.app)에서는 `/omnis/api/…` 가 같은 오리진이라 GET 에 Origin 헤더가 없다 —
프록시는 Origin 이 있을 때만 앱 오리진과 대조하고, 자격은 Bearer 토큰이 증명한다.

## 불변식

깨지면 설계가 무너지는 것들이다. 코드를 고칠 때 이 목록을 먼저 본다.

1. **소셜만으로는 계정이 생기지 않는다.** 구글·카카오는 이미 있는 Omnis 계정으로
   들어오는 또 하나의 문일 뿐이다. 연결은 로그인한 세션에서만 시작할 수 있다.
2. **소셜 이메일로 사람을 짐작해 묶지 않는다.** `User.email` 은 `String?` 이고 unique 도
   아니다. 개인 지메일·카카오 이메일은 회사 계정과 다르고, 카카오는 이메일이 선택
   동의라 아예 없을 수 있다.
3. **돌아갈 오리진은 요청이 정하지 못한다.** 언제나 `lib/sso.ts` 의 앱 화이트리스트에서 온다.
4. **grant 는 1회용이다.** 재사용 차단은 `SsoGrant` 의 `jti` 기본키 INSERT 가 한다.
5. **프로필은 토큰이 아니라 DB 에서 읽는다.** 그래야 퇴사 처리가 토큰 수명을
   기다리지 않고 다음 새로고침에 먹힌다.

## 흐름

```
Hub → GET  /sso/authorize?app=hub&next=/hub/
        ↳ 미로그인: /login?callbackUrl=… → 로그인 후 이 요청으로 복귀
        ↳ 로그인:   302 https://haddscience.github.io/hub/#sso=<grant>
Hub → POST /api/sso/redeem  { token, app }  → 세션 토큰(8시간) + 프로필
Hub → POST /api/sso/verify  { token, app }  → 페이지 로드마다 유효성 재확인
```

### 왜 프래그먼트인가

프래그먼트(`#`)는 서버로 전송되지 않는다. 쿼리스트링으로 넘기면 GitHub Pages 접근
로그와 `Referer` 헤더에 1회용 토큰이 남는다. 받은 즉시 `history.replaceState` 로
주소창에서도 지운다.

### 왜 grant 와 세션을 나누는가

grant 는 배달 중에만 살아 있으면 되므로 60초다. 그 짧은 표를 실제 세션으로 바꾸는
자리(`/api/sso/redeem`)가 **1회용을 강제하는 유일한 지점**이다. 앱이 혼자 서명만
확인한다면 같은 표를 몇 번이고 다시 쓸 수 있다.

### 왜 매번 verify 하는가

세션 토큰의 만료 시각을 앱이 스스로 보고 넘어가면, 퇴사 처리가 토큰 수명(8시간)
만큼 늦게 먹힌다. 서버에 한 번 되물으면 다음 새로고침에 끊긴다.

실패는 두 갈래로 나눈다. **401/403 이면 세션을 지우고**, **네트워크 오류면 저장된
만료 시각을 믿고 버틴다.** 데이터 경계도 아닌 런처가 인터넷이 한 번 끊길 때마다
사람을 쫓아낼 이유는 없다.

### audience

토큰의 `aud` 는 앱 id 다. Hub 용 토큰은 ip-platform 에서 검증에 실패한다. 두 앱이
같은 오리진이라 `localStorage` 를 나눠 쓰므로, 저장 키에도 앱 id 를 넣는다
(`hadd.sso.session.hub`). 앱마다 자기 표를 따로 받지만 그 왕복은 사람 눈에 보이지
않는다 — Omnis 쿠키가 살아 있으면 `/sso/authorize` 가 곧바로 되돌려보낸다.

### 서명

ES256. 정적 앱이 비밀키를 들 수 없으므로 검증은 `/api/sso/verify` 가 대신한다.
그럼에도 대칭키가 아닌 이유는 [troubleshootings/supabase-limits.md](../troubleshootings/supabase-limits.md) §2 에 적었다.
공개키는 `/api/sso/jwks`.

## 파일

| 경로 | 무엇 |
|---|---|
| `lib/sso.ts` | 앱 화이트리스트, 경로 검증, 토큰 발급·검증, grant 소모 |
| `app/sso/authorize/route.ts` | 진입점. 앱·경로를 먼저 검증하고 그 다음 세션을 본다 |
| `app/api/sso/redeem/route.ts` | grant → 세션. 1회용 강제 |
| `app/api/sso/verify/route.ts` | 세션 유효성 재확인 |
| `app/api/sso/jwks/route.ts` | 공개키 |
| `lib/website-auth.ts` | 홈페이지 관리 화면이 부르는 API 의 인증. Bearer 세션 → isActive |
| `app/api/website/**` | 홈페이지 기사 API. 쓰기는 SSO, 읽기는 공개 (`lib/website-posts.ts` · `lib/website-media.ts`) |
| `lib/auth.ts` | NextAuth v5. Credentials + Google + Kakao |
| `lib/auth-identity.ts` | 소셜 연결 규칙. 콜백에서 분리해 실 DB 로 검증 가능하게 |
| `lib/login-guard.ts` | 비밀번호 로그인 시도 제한. 계정 5회 · IP 30회 / 15분. `ActivityLog`(`auth.login`)에 해시로 센다 |
| `lib/password-state.ts` | 관리자가 정한 비밀번호인지. 마지막 `auth.password` 기록이 `reset` 이면 `(main)` 이 바꾸라는 안내(「나중에」 가능)를 띄운다. 막지 않는다 |
| `app/api/account/password/route.ts` | 본인 변경. 지금 비밀번호를 다시 받고, 틀리면 로그인 실패와 같이 센다 |
| `scripts/reset-password.ts` | 관리자 초기화. 무작위 값을 파일(600)에만 쓰고 기존 해시를 먼저 백업한다 |

## 검증

```bash
SSO_SIGNING_KEY="$(cat …/sso-key.json)" npx tsx scripts/verify-sso.ts      # 규칙 36가지
npx tsx scripts/verify-sso-live.ts                                          # 배포본에 실요청
```

`verify-sso.ts` 가 보는 것: 앱 화이트리스트, 오픈 리다이렉트 13종 거부,
audience 격리, 만료, 1회용 강제. `verify-sso-live.ts` 는 배포본이 퇴사자와 없는
계정을 막는지 실제 HTTP 로 확인한다.

## 비밀번호 (2026-11-06)

- 시드(`prisma/seed.ts`)는 개발용 가짜 계정만 만든다. 실제 구성원 계정과 비밀번호 규칙을 저장소에 두지 않는다.
- 세션은 JWT(90일)이고 **무효화 장치가 없다.** `isActive=false` 로 막아도 이미 받은 세션은
  `(main)` 화면에서만 막힌다(레이아웃이 `isActive` 를 본다). 비밀번호를 바꿔도 이미 받은 세션은 화면·API·MCP 모두 그대로다.
  임시 비밀번호 안내는 권하기만 하고 막지 않는다(2026-11-06 핫픽스).
- 인증 기록(`auth.*`)은 `/api/activity` 에 내보내지 않는다.

## 인턴의 SSO — 홈페이지 칼럼만 (2026-12-30)

인턴은 홈페이지 관리(`website-admin*`)로만 넘어간다. 허브 등 다른 앱은 `/sso/authorize` 가 403 으로 끝내고,
`redeem` · `verify` 도 같은 규칙(`ssoAccountAllowed`)으로 다시 본다. 끝나는 날(`accessUntil`)이 지나면 남은 세션도 끊긴다.

`/api/website/*` 는 `requireWebsiteUser` 가 인턴을 기본 거부하고, `lib/access/intern-policy.ts` 의
`INTERN_WEBSITE_API` 에 적힌 경로 · 메서드만 연다. 새 라우트는 표에 넣기 전까지 닫힌다.

| 인턴에게 열림 | 닫힘 |
|---|---|
| 키워드 보기 · 수집 · 예약 · 예약 풀기 | 키워드 버리기 · 되살리기 · 근거 빼기 |
| 초안 목록 · 보기 · 만들기, 본인 초안 고치기 · 버리기 | 남의 초안 고치기 · 버리기, 검토 요청 · 승인 · 게시 |
| 본인이 고치고 있는 초안의 사진 올리기 | 그 밖의 기사 id 로 사진 올리기, 글 쓰기 · 고치기 · 삭제 · 고정 · 순서, 통계, 번역 |

시험: `lib/website-auth.test.ts`(라우트 전부를 찾아 실제 핸들러를 부른다), `lib/access/intern-policy.test.ts`.

## 인턴 화면 막기 (2026-12-14)

인턴에게 닫힌 화면은 **`proxy.ts` 에서 page 를 그리기 전에** `/chat` 으로 307 보낸다(HTML · RSC 요청 모두).

- 판정: `lib/access/intern-policy.ts` `internPageGated` — `app/(main)` 아래(`lib/login-return.ts` `PROTECTED_PREFIXES`, `/account` 제외)인데 `INTERN_PAGES` 에 없는 주소. 새 `app/(main)` 폴더는 `login-return.test.ts` 가 목록에 넣게 해서 저절로 막힌다.
- 역할: 프록시가 `authProxy`(NextAuth 감싸개)로 세션을 읽는다. jwt 콜백이 계정을 다시 읽으므로 역할 전환이 바로 먹는다. 판정에 걸리는 주소(인턴에게 닫힌 화면)를 직원이 열 때만 DB 를 한 번 더 읽는다.
- 까닭: `app/(main)/layout.tsx` 의 `redirect` 는 layout 과 page 가 함께 그려져, 넘어가기 전에 page 가 읽은 회사 자료(거래처 · 견적 · 회사 기록 · 과제 · 시장기업)가 응답에 실렸다. layout 의 판정은 두 번째 겹으로 남긴다.
- 허용은 정확히: 업무는 `tasks` · `tasks/:uuid` 만(`tasks/*` 는 `tasks/projects` 까지 열었다).
- 시험: `lib/access/intern-policy.test.ts`(판정), `tests/feature/intern-role.spec.ts` 「닫힌 화면은 그리기 전에 돌려보낸다」(`app/(main)` 의 화면 전부를 인턴으로 열어 응답에 시드 회사 자료 이름이 없는지, 직원에게는 보이는지).

## 하지 말 것

- 네이버웍스·Supabase 를 인증 앵커로 되돌리기 (검토 후 기각. 외부 IdP 에 재직 증명을
  맡기면 회사가 그 도구를 바꿀 때 계정이 통째로 흔들린다)
- `next` 파라미터를 검증 없이 쓰기
- 토큰을 쿼리스트링으로 넘기기
- grant 수명을 늘려 "편하게" 만들기
