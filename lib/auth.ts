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
    },
    async authorize(credentials, request) {
      const identifier = normalizeLoginName(String(credentials?.identifier ?? ""))
      const code = String(credentials?.code ?? "").trim()
      if (!identifier || !isCodeShape(code)) return null
      const ip = clientIp(request?.headers)
      const before = await loginAttemptInfo(identifier, ip)
      if (before.locked) throw new LoginFailed(encodeAttemptCode(before))
      const user = await verifyLoginCode(identifier, code)
      if (!user) {
        await recordLoginFailure(identifier, ip)
        throw new LoginFailed(encodeAttemptCode(await loginAttemptInfo(identifier, ip)))
      }
      await recordLoginSuccess(user.id, identifier)
      await prisma.activityLog.create({
        data: { userId: user.id, entity: PASSWORD_ENTITY, entityId: user.id, action: "code_login", title: "로그인 코드로 로그인" },
      })
      return { id: user.id, name: user.name, email: user.email, role: user.role }
    },
  }),
]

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
     * 3. 연결 안 됐고 로그인도 안 됨 → 거부. 소셜만으로는 계정이 생기지 않는다.
     *
     * 3번이 이 설계의 핵심이다. 소셜 이메일로 사람을 짐작해 새 계정을 만들면
     * 구글 계정 가진 아무나 사내 업무 데이터에 들어온다.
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
      if (!current?.user?.id) return "/login?error=notlinked"

      const result = await linkIdentity(current.user.id, social)
      if (!result.ok) return `/settings/profile?error=${result.reason}`
      return true
    },

    async jwt({ token, user, account }) {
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
      } else if (token.id) {
        // 요청마다 계정을 다시 읽는다 — 역할 · 비활성 · 끝나는 날이 다음 요청에 바로 먹는다(인턴 ↔ 직원 전환 포함).
        // 없는 계정(DB reseed)도 세션을 끊는다(그러지 않으면 후속 write 에서 FK violation)
        let current: { role: string; isActive: boolean; accessUntil: Date | null } | null
        try {
          current = await prisma.user.findUnique({
            where: { id: token.id as string },
            select: { role: true, isActive: true, accessUntil: true },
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
  session: {
    strategy: "jwt",
    maxAge: 90 * 24 * 60 * 60,
    updateAge: 60,
  },
  jwt: {
    maxAge: 90 * 24 * 60 * 60,
  },
})

export const { handlers, signIn, signOut } = nextAuth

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
