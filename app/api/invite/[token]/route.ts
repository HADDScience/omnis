import { NextRequest, NextResponse } from "next/server"
import { apiError, parseJson } from "@/lib/api"
import { clientIp, loginLockState, recordLoginFailure } from "@/lib/login-guard"
import {
  findInvite,
  hashInviteToken,
  INVITE_COOKIE,
  INVITE_COOKIE_MAX_AGE,
  redeemInvite,
  SOCIAL_AT_INVITE,
} from "@/lib/invite"

/**
 * 초대 링크(공개 — 세션 없이 부른다). 화면: app/invite/[token]/page.tsx · 규칙: lib/invite.ts
 *
 * GET  → 초대받은 이름만
 * POST { password } → 링크를 쓰고 비밀번호를 정한다. 그 뒤 화면이 이름 · 비밀번호로 로그인한다
 * POST { social }   → (SOCIAL_AT_INVITE 일 때만) 링크 원문을 짧은 쿠키에 싣는다. 화면이 이어서 소셜 로그인을 보낸다
 *
 * 쓸 수 없는 링크는 로그인 실패와 같이 IP 로 센다(lib/login-guard.ts) — 링크를 찍어 맞히는 시도를 같은 잠금으로 막는다.
 * 어떤 링크든 같은 답(404)이라 있는지 · 썼는지 · 만료됐는지 드러나지 않는다.
 */
type Props = { params: Promise<{ token: string }> }

const GONE = "쓸 수 없는 링크입니다. 링크를 보낸 분께 새 링크를 요청하세요."
const LOCKED = "시도가 너무 많아 잠시 막혔습니다. 15분 뒤 다시 시도하세요."

/** 잠금 키 — 링크마다 따로(원문은 남기지 않는다). 실제로 막는 것은 IP 쪽이다 */
const guardKey = (token: string) => `invite:${hashInviteToken(token).slice(0, 16)}`

async function locked(req: NextRequest, token: string) {
  return (await loginLockState(guardKey(token), clientIp(req.headers))).locked
}

async function miss(req: NextRequest, token: string) {
  await recordLoginFailure(guardKey(token), clientIp(req.headers))
  return apiError(404, GONE)
}

export async function GET(req: NextRequest, { params }: Props) {
  const { token } = await params
  if (await locked(req, token)) return apiError(429, LOCKED)
  const invite = await findInvite(token)
  if (!invite) return miss(req, token)
  return NextResponse.json({ name: invite.name, social: SOCIAL_AT_INVITE }, { headers: { "Cache-Control": "no-store" } })
}

export async function POST(req: NextRequest, { params }: Props) {
  const { token } = await params
  if (await locked(req, token)) return apiError(429, LOCKED)
  const body = await parseJson<{ password?: unknown; social?: unknown }>(req)

  if (body?.social !== undefined) {
    if (!SOCIAL_AT_INVITE || (body.social !== "google" && body.social !== "kakao")) return apiError(400, "지원하지 않는 방식입니다.")
    if (!(await findInvite(token))) return miss(req, token)
    const res = NextResponse.json({ success: true })
    res.cookies.set(INVITE_COOKIE, token, {
      httpOnly: true,
      secure: req.nextUrl.protocol === "https:",
      sameSite: "lax",
      path: "/",
      maxAge: INVITE_COOKIE_MAX_AGE,
    })
    return res
  }

  const password = typeof body?.password === "string" ? body.password : ""
  if (!password) return apiError(400, "비밀번호를 입력하세요.")
  const result = await redeemInvite(token, password)
  if (!result.ok) return result.reason === "password" ? apiError(400, result.message) : miss(req, token)
  return NextResponse.json({ success: true, name: result.name })
}
