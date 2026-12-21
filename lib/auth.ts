import NextAuth, { CredentialsSignin, type Session } from "next-auth"
import type { Provider } from "next-auth/providers"
import Credentials from "next-auth/providers/credentials"
import Google from "next-auth/providers/google"
import Kakao from "next-auth/providers/kakao"
import { compareSync } from "bcryptjs"
import { prisma } from "./db"
import { resolveIdentity, linkIdentity, rememberIdentityEmail } from "./auth-identity"
import { BASE_PATH } from "./base-path"
import { clientIp, loginAttemptInfo, recordLoginFailure, recordLoginSuccess } from "./login-guard"
import { encodeAttemptCode, normalizeLoginName } from "./login-attempts"
import { verifyLoginCode } from "./login-code-server"
import { isCodeShape } from "./login-code"
import { PASSWORD_ENTITY } from "./password-state"
import { accessExpired } from "./access/intern-policy"
import { authErrorSummary, sessionDropReason } from "./auth-log"
import { LINK_COOKIE, LINK_TTL_MS, decodePending, encodePending, linkLoginPath, readCookie } from "./social-link-pending"
import { safeReturnPath } from "./login-return"
import { epochProofMatches, epochStale, tokenEpoch } from "./session-epoch"

const authSecret = () => process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || ""

/** 세션 길이 — 180일. 쓰는 동안 계속 늘어난다(updateAge: 요청마다 쿠키를 다시 써서 그때부터 180일) */
export const SESSION_MAX_AGE_S = 180 * 24 * 60 * 60

/** next/headers 의 쿠키 저장소 — Auth.js 라우트 안에서만 쓴다. 밖(시험 등)이면 null */
async function cookieJar() {
  try {
    const { cookies } = await import("next/headers")
    return await cookies()
  } catch {
    return null
  }
}

/** Auth.js 가 소셜 왕복 동안 쥐고 있는 돌아갈 곳 — 같은 오리진 경로만 */
function returnPathFromCallbackCookie(raw: string | undefined): string | null {
  if (!raw) return null
  try {
    const u = new URL(raw, "https://same-origin.invalid")
    return safeReturnPath(`${u.pathname}${u.search}`)
  } catch {
    return null
  }
}

/**
 * 로그인 실패 — `code` 에 남은 횟수 · 잠금 시각을 싣는다(lib/login-attempts.ts, 로그인 화면이 읽는다).
 * 없는 이름 · 틀린 비밀번호 · 쉬는 계정이 모두 같은 모양이라 계정이 있는지 드러나지 않는다.
 */
class LoginFailed extends CredentialsSignin {
  constructor(code: string) {
    super()
    this.code = code
  }
}

// 소셜은 자격증명이 실제로 설정된 것만 켠다.
// 키 없이 프로바이더를 등록하면 로그인 화면에 버튼은 뜨는데 누르면 깨진다.
const providers: Provider[] = [
  Credentials({
    credentials: {
      name: { label: "이름", type: "text" },
      password: { label: "비밀번호", type: "password" },
    },
    async authorize(credentials, request) {
      if (!credentials?.name || !credentials?.password) return null
      // 잠금 키와 조회가 같은 이름을 보게 — 앞뒤 공백 · 자모 분리(NFD)를 정리한다
      const name = normalizeLoginName(credentials.name as string)
      if (!name) return null
      const ip = clientIp(request?.headers)

      // 잠긴 동안에는 대조하지 않는다(lib/login-guard.ts)
      const before = await loginAttemptInfo(name, ip)
      if (before.locked) throw new LoginFailed(encodeAttemptCode(before))

      const user = await prisma.user.findUnique({ where: { name } })

      // 시험 계정은 비밀번호로 들어오지 못한다 — MCP 토큰으로만 쓴다(lib/test-accounts.ts). 실패와 같은 모양으로 답한다
      // 끝나는 날이 지난 계정(인턴 기간 끝)도 쉬는 계정과 같은 모양으로 막는다 — 기록은 그대로 남는다
      if (!user || !user.isActive || accessExpired(user.accessUntil) || user.isTestAccount || !compareSync(credentials.password as string, user.passwordHash)) {
        await recordLoginFailure(name, ip)
        throw new LoginFailed(encodeAttemptCode(await loginAttemptInfo(name, ip)))
      }
      await recordLoginSuccess(user.id, name)

      return {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      }
    },
  }),
  // 로그인 코드(웍스 메일로 받은 6자리) — 처음 로그인 · 비밀번호를 잊었을 때. 들어오면 새 비밀번호를 만들 때까지 앱을 막는다
  // (ActivityLog auth.password 의 code_login — lib/password-notice.ts). 규칙: lib/login-code.ts
  Credentials({
    id: "login-code",
    credentials: {
      identifier: { label: "이름 또는 웍스 메일", type: "text" },
      code: { label: "로그인 코드", type: "text" },
      // "1" 이면 연결 대기 중인 소셜(서명 쿠키)을 이 계정에 잇는다 — lib/social-link-pending.ts
      link: { label: "소셜 연결", type: "text" },
    },
    async authorize(credentials, request) {
      const identifier = normalizeLoginName(String(credentials?.identifier ?? ""))
      const code = String(credentials?.code ?? "").trim()
      if (!identifier || !isCodeShape(code)) return null
      const ip = clientIp(request?.headers)
      const before = await loginAttemptInfo(identifier, ip)
      if (before.locked) throw new LoginFailed(encodeAttemptCode(before))
      const found = await verifyLoginCode(identifier, code)
      // 끝나는 날이 지난 계정(인턴 기간 끝)은 코드가 맞아도 막는다 — 비밀번호 로그인과 같은 모양
      const user = found && !accessExpired(found.accessUntil) ? found : null
      if (!user) {
        await recordLoginFailure(identifier, ip)
        throw new LoginFailed(encodeAttemptCode(await loginAttemptInfo(identifier, ip)))
      }
      await recordLoginSuccess(user.id, identifier)
      await prisma.activityLog.create({
        data: { userId: user.id, entity: PASSWORD_ENTITY, entityId: user.id, action: "code_login", title: "로그인 코드로 로그인" },
      })
      if (String(credentials?.link ?? "") === "1") await linkPendingSocial(user.id, request?.headers?.get("cookie"))
      return { id: user.id, name: user.name, email: user.email, role: user.role }
    },
  }),
]

/**
 * 웍스 메일 코드로 본인임이 확인된 사람에게, 연결 대기 중인 소셜을 잇는다(2026-12-21).
 * 누구에게 이을지는 코드가 정한다 — 소셜 이메일 · 표시명은 보지 않는다. 쿠키는 쓰든 못 쓰든 지운다.
 * 잇지 못해도(이미 남에게 연결 · 같은 제공자가 이미 있음) 로그인은 그대로 된다 — 코드로 본인은 확인됐다.
 */
async function linkPendingSocial(userId: string, cookieHeader: string | null | undefined) {
  const pending = decodePending(readCookie(cookieHeader, LINK_COOKIE), authSecret())
  ;(await cookieJar())?.delete(LINK_COOKIE)
  if (!pending) return
  const result = await linkIdentity(userId, { provider: pending.provider, providerAccountId: pending.providerAccountId, email: pending.email })
  await prisma.activityLog.create({
    data: {
      userId,
      entity: "auth.social",
      entityId: userId,
      action: result.ok ? "linked" : `link_${result.reason}`,
      title: `${pending.provider} 로그인 연결${result.ok ? "" : " 못 함"} — 로그인 코드로 본인 확인`,
    },
  })
}

if (process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) providers.push(Google)
if (process.env.AUTH_KAKAO_ID && process.env.AUTH_KAKAO_SECRET) providers.push(Kakao)

/** 로그인 화면이 어떤 소셜 버튼을 그릴지 판단할 때 쓴다. */
export const enabledSocialProviders = providers
  .map((p) => (typeof p === "function" ? p() : p))
  .map((p) => p.id)
  .filter((id): id is "google" | "kakao" => id === "google" || id === "kakao")

const nextAuth = NextAuth({
  providers,
  callbacks: {
    /**
     * 소셜로 들어온 요청을 어떻게 처리할지 정한다.
     *
     * 1. 이미 연결된 소셜  → 그 자체 계정으로 로그인
     * 2. 연결 안 됐는데 로그인 중 → 지금 계정에 연결 (설정에서 "연결" 누른 경우)
     * 3. 연결 안 됐고 로그인도 안 됨 → 로그인하지 않는다. 소셜만으로는 계정이 생기지도, 남의 계정에 붙지도 않는다.
     *    대신 소셜 정보를 서명한 10분짜리 쿠키에 담아 로그인 화면(「처음이시네요」)으로 보내고, 거기서
     *    옴니스 이름 → 웍스 메일 코드로 본인임을 보인 사람에게만 잇는다(2026-12-21, lib/social-link-pending.ts).
     *
     * 3번이 이 설계의 핵심이다. 소셜 이메일 · 표시명으로 사람을 짐작해 계정을 만들거나 묶으면
     * 구글 계정 가진 아무나 사내 업무 데이터에 들어온다. 누구 계정인지는 언제나 회사 메일로 받은 코드가 정한다.
     */
    async signIn({ user, account }) {
      if (!account || account.provider === "credentials" || account.provider === "login-code") return true

      // 이메일은 account 가 아니라 제공자 프로필에서 온 user 에 실린다.
      const social = {
        provider: account.provider,
        providerAccountId: account.providerAccountId,
        email: user.email ?? null,
      }

      if (await resolveIdentity(social)) {
        await rememberIdentityEmail(social)
        return true
      }

      const current = await authWithIntern()
      if (!current?.user?.id) {
        const secret = authSecret()
        const provider = account.provider
        if (!secret || (provider !== "google" && provider !== "kakao")) return `${BASE_PATH}/login?error=notlinked`
        const jar = await cookieJar()
        if (!jar) return `${BASE_PATH}/login?error=notlinked`
        jar.set(LINK_COOKIE, encodePending({ provider, providerAccountId: account.providerAccountId, email: social.email, at: Date.now() }, secret), {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          path: "/",
          maxAge: LINK_TTL_MS / 1000,
        })
        const back = returnPathFromCallbackCookie(jar.get("__Secure-authjs.callback-url")?.value ?? jar.get("authjs.callback-url")?.value)
        return `${BASE_PATH}${linkLoginPath(provider, back)}`
      }

      const result = await linkIdentity(current.user.id, social)
      if (!result.ok) return `/settings/profile?error=${result.reason}`
      return true
    },

    async jwt({ token, user, account, trigger, session }) {
      if (user && account) {
        if (account.provider === "credentials" || account.provider === "login-code") {
          token.id = user.id
          token.role = (user as { role?: string }).role
        } else {
          // 소셜 프로필이 아니라 연결된 자체 계정을 세션에 싣는다.
          // 화면에 뜨는 이름은 언제나 옴니스 계정 이름이어야 한다.
          const owner = await resolveIdentity({
            provider: account.provider,
            providerAccountId: account.providerAccountId,
          })
          if (!owner) return {}
          token.id = owner.id
          token.role = owner.role
          token.name = owner.name
          token.email = owner.email
        }
        // 세션 세대 — 「다른 기기 모두 로그아웃」 이 올리면 이 세션은 다음 요청에서 끊긴다(lib/session-epoch.ts)
        const me = await prisma.user.findUnique({ where: { id: token.id as string }, select: { sessionEpoch: true } })
        token.epoch = me?.sessionEpoch ?? 0
      } else if (token.id) {
        // 요청마다 계정을 다시 읽는다 — 역할 · 비활성 · 끝나는 날이 다음 요청에 바로 먹는다(인턴 ↔ 직원 전환 포함).
        // 없는 계정(DB reseed)도 세션을 끊는다(그러지 않으면 후속 write 에서 FK violation)
        let current: { role: string; isActive: boolean; accessUntil: Date | null; sessionEpoch: number } | null
        try {
          current = await prisma.user.findUnique({
            where: { id: token.id as string },
            select: { role: true, isActive: true, accessUntil: true, sessionEpoch: true },
          })
        } catch (err) {
          // 계정을 못 읽으면 세션이 비고 화면 API 가 401 이 된다 — 까닭을 남긴다(2026-12-14 운영 401, 토큰 값은 남기지 않는다)
          console.error("[auth:jwt] 계정 읽기 실패", { userId: token.id, error: authErrorSummary(err) })
          throw err
        }
        const dropped = sessionDropReason(current && { isActive: current.isActive, accessExpired: accessExpired(current.accessUntil) })
        if (dropped) {
          console.warn("[auth:jwt] 세션을 끊음", { userId: token.id, reason: dropped })
          return {}
        }
        // 「다른 기기 모두 로그아웃」 을 누른 기기만 새 세대로 갈아탄다 — 서버가 서명한 증표가 있어야 한다
        const proof = trigger === "update" ? (session as { epochProof?: unknown } | undefined)?.epochProof : undefined
        if (proof !== undefined && epochProofMatches(token.id as string, current!.sessionEpoch, proof, authSecret())) {
          token.epoch = current!.sessionEpoch
        }
        if (epochStale(token.epoch, current!.sessionEpoch)) {
          console.warn("[auth:jwt] 세션을 끊음", { userId: token.id, reason: "다른 기기 로그아웃", tokenEpoch: tokenEpoch(token.epoch) })
          return {}
        }
        token.role = current!.role
      }
      token.lastActiveAt = Date.now()
      return token
    },

    async session({ session, token }) {
      // jwt 가 {} 를 돌려준 세션(끊긴 계정)은 사람이 없는 세션이다 — 쿠키는 있는데 세션이 빈 경우라 남긴다
      if (!token.id) console.warn("[auth:session] 쿠키는 있는데 세션이 비었다", { hasUser: Boolean(session.user) })
      if (session.user && token.id) {
        session.user.id = token.id as string
        ;(session.user as { role?: string }).role = token.role as string
      }
      ;(session as { lastActiveAt?: number }).lastActiveAt = token.lastActiveAt as number | undefined
      return session
    },

    /**
     * 로그인·로그아웃 뒤 돌아갈 곳. 화면은 "/tasks" 처럼 앱 안 경로를 넘기는데,
     * NextAuth 는 그것을 호스트 루트에 붙인다 — basePath(/omnis) 아래 뜰 때는 그
     * 자리가 홈페이지라 404 다. 앱 안 경로면 basePath 를 붙이고, 다른 오리진은 막는다.
     */
    async redirect({ url, baseUrl }) {
      if (url.startsWith("/")) {
        return `${baseUrl}${url.startsWith(`${BASE_PATH}/`) || url === BASE_PATH ? url : `${BASE_PATH}${url}`}`
      }
      return new URL(url).origin === baseUrl ? url : `${baseUrl}${BASE_PATH}`
    },
  },
  /**
   * Auth.js 의 오류 · 경고를 운영 로그에 — 쿠키를 못 푸는 경우(JWTSessionError)도 여기로 온다.
   * 토큰 · 쿠키 값은 지우고 한 줄로만(lib/auth-log.ts). debug 는 남기지 않는다
   */
  logger: {
    error(err) {
      console.error("[auth:error]", authErrorSummary(err))
    },
    warn(code) {
      console.warn("[auth:warn]", code)
    },
    debug() {},
  },
  // basePath 아래 뜰 때 NextAuth 가 자기 경로를 알아야 콜백·로그인 화면 주소가 맞는다.
  basePath: `${BASE_PATH}/api/auth`,
  pages: {
    signIn: `${BASE_PATH}/login`,
  },
  // 2026-12-21: 90일 → 180일. 쓰는 동안 계속 늘어난다(마지막으로 쓴 날부터 180일). 실측 · 까닭: omnis-reports/login-ux-261221.md
  session: {
    strategy: "jwt",
    maxAge: SESSION_MAX_AGE_S,
    updateAge: 60,
  },
  jwt: {
    maxAge: SESSION_MAX_AGE_S,
  },
})

export const { handlers, signIn, signOut } = nextAuth

/** 세션 갱신(서버) — 「다른 기기 모두 로그아웃」 이 누른 기기의 세션을 새 세대로 바꿀 때 쓴다 */
export const updateSession = nextAuth.unstable_update

type SessionOf = Session | null

/**
 * 인턴 세션도 돌려준다 — 인턴에게 연 화면 · API(lib/access/intern-policy.ts INTERN_PAGES · INTERN_API)만 이걸 부른다.
 * 부르는 쪽은 인턴이면 lib/access/principal.ts 의 범위로 행을 거른다. 짝 시험: lib/access/intern-gate.test.ts
 */
export const authWithIntern = (): Promise<SessionOf> => (nextAuth.auth as () => Promise<SessionOf>)()

/**
 * proxy.ts 에서 세션을 읽는 감싸개 — jwt 콜백이 계정을 다시 읽어 역할(인턴)을 그 자리에서 안다.
 * 인턴에게 닫힌 화면을 그리기 전에 돌려보내는 데만 쓴다(lib/access/intern-policy.ts internPageGated).
 */
export const authProxy = nextAuth.auth

/**
 * 세션 — 인턴은 없는 것으로 본다(기본 거부). 새 화면 · 새 API 가 이것을 부르면 인턴에게는 저절로 닫힌다.
 * 역할은 jwt 콜백이 요청마다 DB 에서 다시 읽은 값이다.
 */
export async function auth(): Promise<SessionOf> {
  const session = await authWithIntern()
  if ((session?.user as { role?: string } | undefined)?.role === "INTERN") return null
  return session
}
