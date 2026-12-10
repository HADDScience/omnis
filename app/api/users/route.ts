import { NextResponse } from "next/server"
import { prisma } from "@/lib/db"
import { authWithIntern as auth } from "@/lib/auth"
import { isIntern } from "@/lib/access/principal"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"

export async function GET() {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  }

  // 인턴도 구성원 명단은 본다(1:1 · 단톡방을 만들 사람을 고르려고, 정우창 결정 2026-12-10) — 이름 · 직급 · 부서만, 역할은 빼고
  if (await isIntern(session.user.id)) {
    const people = await prisma.user.findMany({
      where: ACTIVE_MEMBER_WHERE,
      select: { id: true, name: true, position: true, department: true },
      orderBy: { name: "asc" },
    })
    return NextResponse.json(people)
  }
  const users = await prisma.user.findMany({
    where: ACTIVE_MEMBER_WHERE,
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" },
  })
  return NextResponse.json(users)
}
