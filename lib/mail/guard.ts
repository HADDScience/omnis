// 메일 API 의 문 — 로그인한 직원 본인만. 인턴 · 만료 계정 · 로그아웃은 메일이 없는 것처럼 404.
// 관리자도 남의 메일을 보지 않는다 — 모든 함수가 세션의 userId 만 쓰고, 요청에서 사람을 받지 않는다. 서버 전용.
import { authWithIntern as auth } from "@/lib/auth"
import { accessExpired } from "@/lib/access/intern-policy"
import { prisma } from "@/lib/db"
import { people } from "@/lib/flags"
import { mailAllowedFor } from "./access"

export async function mailUser(): Promise<{ id: string; name: string; email: string | null } | null> {
  const session = await auth()
  const id = session?.user?.id
  if (!id) return null
  return mailUserById(id)
}

/**
 * 직원인가 · 메일 탭 대상(mail.users)인가를 DB 한 번에 본다 — principalFor · mailAllowed 를 차례로 부르면 사용자 행을 세 번 읽었다
 * (DB 왕복 하나가 80ms 안팎). 판정은 principalFor 와 같다: 활성 · 기간 안 · 인턴 아님
 */
export async function mailUserById(id: string): Promise<{ id: string; name: string; email: string | null } | null> {
  const [p, user] = await Promise.all([
    people("mail.users"),
    prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true, role: true, isActive: true, accessUntil: true } }),
  ])
  if (!user) return null
  const staff = user.isActive && !accessExpired(user.accessUntil) && user.role !== "INTERN"
  if (!mailAllowedFor(p, { id, name: user.name, staff })) return null
  return { id: user.id, name: user.name, email: user.email }
}
