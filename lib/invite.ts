// 초대 링크 — 계정은 초대를 만들 때(scripts/invite.ts) 비활성으로 미리 만들고, 링크를 연 사람이 비밀번호를 정하면 켠다.
// 설계: omnis-reports/intern-role-design-261209.md §2-6. 시험: lib/invite.test.ts
//
// - 링크 원문은 만들 때 한 번만 보여 준다. DB 에는 sha256 만 둔다(InviteLink.tokenHash)
// - 한 번만 쓴다 — usedAt 을 조건부 UPDATE 로 채우고, 바뀐 줄이 정확히 1이어야 계정을 켠다. 동시에 두 번 눌러도 하나만 지난다
// - 소셜만으로 계정이 생기지 않는다(인증 불변식 1). 계정은 이미 있고, 링크 원문이 그 계정의 주인임을 보인다
import { createHash, randomBytes } from "node:crypto"
import { cookies } from "next/headers"
import { hash, hashSync } from "bcryptjs"
import { prisma } from "./db"
import { accessExpired } from "./access/intern-policy"
import type { SocialAccount } from "./auth-identity"
import { BASE_PATH } from "./base-path"
import { passwordProblem } from "./password-policy"
import { PASSWORD_ENTITY } from "./password-state"

export const DEFAULT_PUBLIC_URL = "https://omnis.haddscience.com"

/** 링크 원문 — 32바이트 무작위, URL 에 그대로 넣을 수 있는 base64url(43글자) */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/

export const hashInviteToken = (token: string): string => createHash("sha256").update(token).digest("hex")
export const isInviteTokenShape = (token: unknown): token is string => typeof token === "string" && TOKEN_SHAPE.test(token)

export function newInviteToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url")
  return { token, tokenHash: hashInviteToken(token) }
}

/** 초대 링크 주소 — 운영 기본값은 omnis.haddscience.com */
export function inviteUrl(token: string, base: string = process.env.PUBLIC_URL ?? DEFAULT_PUBLIC_URL): string {
  return `${base.replace(/\/+$/, "")}${BASE_PATH}/invite/${token}`
}

/** 아무도 모르는 비밀번호의 해시 — 초대를 받기 전 계정은 비밀번호로 들어올 수 없다(isActive=false 이기도 하다) */
export const unusableHash = (): string => hashSync(randomBytes(32).toString("base64url"), 10)

export type InviteState = "ok" | "missing" | "used" | "expired" | "ended"

/** 링크를 쓸 수 있나 — 없음 · 이미 씀 · 링크 만료 · 계정 끝나는 날 지남(인턴 기간이 먼저 끝난 경우) */
export function inviteState(
  row: { usedAt: Date | null; expiresAt: Date; user: { accessUntil: Date | null } | null } | null,
  now = new Date(),
): InviteState {
  if (!row || !row.user) return "missing"
  if (row.usedAt) return "used"
  if (row.expiresAt.getTime() <= now.getTime()) return "expired"
  if (accessExpired(row.user.accessUntil, now)) return "ended"
  return "ok"
}

export interface OpenInvite {
  id: string
  userId: string
  name: string
}

/** 쓸 수 있는 초대면 그 계정 이름, 아니면 null(왜 안 되는지는 밖에 알리지 않는다) */
export async function findInvite(token: string, now = new Date()): Promise<OpenInvite | null> {
  if (!isInviteTokenShape(token)) return null
  const row = await prisma.inviteLink.findUnique({
    where: { tokenHash: hashInviteToken(token) },
    select: { id: true, userId: true, usedAt: true, expiresAt: true, user: { select: { name: true, accessUntil: true } } },
  })
  if (!row || inviteState(row, now) !== "ok") return null
  return { id: row.id, userId: row.userId, name: row.user.name }
}

export type RedeemResult = { ok: true; name: string } | { ok: false; reason: "invalid" } | { ok: false; reason: "password"; message: string }

/**
 * 링크를 쓰고 비밀번호를 정한다 — 한 트랜잭션: 링크 소모(조건부, 정확히 1줄) → 비밀번호 · 계정 켜기 → 기록.
 * 비밀번호 규칙은 본인 변경과 같다(lib/password-policy.ts)
 */
export async function redeemInvite(token: string, password: string, now = new Date()): Promise<RedeemResult> {
  if (!isInviteTokenShape(token)) return { ok: false, reason: "invalid" }
  const problem = passwordProblem(password)
  if (problem) return { ok: false, reason: "password", message: problem }
  // bcrypt 는 느리다 — 트랜잭션을 열기 전에 만든다
  const passwordHash = await hash(password, 10)
  return prisma.$transaction(async (tx) => {
    const invite = await tx.inviteLink.findUnique({
      where: { tokenHash: hashInviteToken(token) },
      select: { id: true, userId: true, user: { select: { name: true, accessUntil: true } } },
    })
    if (!invite || accessExpired(invite.user.accessUntil, now)) return { ok: false, reason: "invalid" } as const
    const used = await tx.inviteLink.updateMany({
      where: { id: invite.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    })
    if (used.count !== 1) return { ok: false, reason: "invalid" } as const
    await tx.user.update({ where: { id: invite.userId }, data: { passwordHash, isActive: true } })
    await tx.activityLog.create({
      data: { userId: invite.userId, entity: PASSWORD_ENTITY, entityId: invite.userId, action: "invite", title: "초대 링크로 비밀번호 설정" },
    })
    return { ok: true, name: invite.user.name } as const
  })
}

// ─── 비밀번호 대신 카카오 · 구글로 받기 ─────────────────────────────
//
// 초대 화면이 링크 원문을 짧은 쿠키에 싣고 소셜 로그인을 보낸다. 돌아온 소셜 콜백(lib/auth.ts signIn)이
// redeemInviteFromCookie 를 부르면 그 계정에 소셜을 붙이고 링크를 소모한다.
// lib/auth.ts 에 그 한 줄이 들어가기 전에는 SOCIAL_AT_INVITE 를 false 로 둔다 — 버튼이 떠도 콜백이 받지 못한다.

export const SOCIAL_AT_INVITE = false
export const INVITE_COOKIE = "omnis_invite"
/** 소셜 왕복에 넉넉한 시간 */
export const INVITE_COOKIE_MAX_AGE = 10 * 60

/**
 * 링크 원문으로 그 계정에 소셜을 붙이고 링크를 소모한다 — 한 트랜잭션. 붙지 못하면(남의 계정에 이미 붙은 소셜 ·
 * 이 계정에 같은 제공자가 이미 있음) 링크도 소모하지 않는다. 붙었으면 true
 */
export async function redeemInviteBySocial(token: string | null | undefined, social: SocialAccount, now = new Date()): Promise<boolean> {
  if (!isInviteTokenShape(token)) return false
  try {
    return await prisma.$transaction(async (tx) => {
      const invite = await tx.inviteLink.findUnique({
        where: { tokenHash: hashInviteToken(token) },
        select: { id: true, userId: true, user: { select: { accessUntil: true } } },
      })
      if (!invite || accessExpired(invite.user.accessUntil, now)) return false
      const used = await tx.inviteLink.updateMany({ where: { id: invite.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } })
      if (used.count !== 1) return false
      const existing = await tx.userIdentity.findUnique({
        where: { provider_providerAccountId: { provider: social.provider, providerAccountId: social.providerAccountId } },
        select: { userId: true },
      })
      // 남의 계정에 붙은 소셜이면 되돌린다(링크 소모까지)
      if (existing && existing.userId !== invite.userId) throw new InviteSocialRejected()
      if (!existing)
        await tx.userIdentity.create({
          data: { userId: invite.userId, provider: social.provider, providerAccountId: social.providerAccountId, email: social.email ?? null },
        })
      await tx.user.update({ where: { id: invite.userId }, data: { isActive: true } })
      await tx.activityLog.create({
        data: { userId: invite.userId, entity: PASSWORD_ENTITY, entityId: invite.userId, action: "invite_social", title: `초대 링크로 ${social.provider} 연결` },
      })
      return true
    })
  } catch (err) {
    // 같은 제공자가 이 계정에 이미 있음(userId+provider 유니크) · 남의 소셜 — 둘 다 붙이지 않고 링크를 남긴다
    if (err instanceof InviteSocialRejected || (err as { code?: string }).code === "P2002") return false
    throw err
  }
}

class InviteSocialRejected extends Error {}

/** 소셜 콜백에서 — 초대 화면이 실어 둔 쿠키를 읽어 redeemInviteBySocial 로 넘긴다 */
export async function redeemInviteFromCookie(social: SocialAccount): Promise<boolean> {
  const token = (await cookies()).get(INVITE_COOKIE)?.value
  return token ? redeemInviteBySocial(token, social) : false
}
