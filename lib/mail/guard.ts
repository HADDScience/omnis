// 메일 API 의 문 — 로그인한 직원 본인만. 인턴 · 만료 계정 · 로그아웃은 메일이 없는 것처럼 404.
// 관리자도 남의 메일을 보지 않는다 — 모든 함수가 세션의 userId 만 쓰고, 요청에서 사람을 받지 않는다. 서버 전용.
import { authWithIntern as auth } from "@/lib/auth"
import { principalFor } from "@/lib/access/principal"
import { prisma } from "@/lib/db"

export async function mailUser(): Promise<{ id: string; name: string; email: string | null } | null> {
  const session = await auth()
  const id = session?.user?.id
  if (!id) return null
  if ((await principalFor(id)).kind !== "staff") return null
  return prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true } })
}
