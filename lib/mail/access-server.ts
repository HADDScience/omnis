// 메일 탭을 쓰는 사람 — 서버. lib/flags.ts 의 mail.users(30초 캐시) + 직원인가.
import { people } from "@/lib/flags"
import { principalFor } from "@/lib/access/principal"
import { prisma } from "@/lib/db"
import { mailAllowedFor } from "./access"

export async function mailAllowed(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false
  const [p, principal, user] = await Promise.all([
    people("mail.users"),
    principalFor(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
  ])
  return mailAllowedFor(p, { id: userId, name: user?.name ?? null, staff: principal.kind === "staff" })
}
