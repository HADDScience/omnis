import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { prisma } from "@/lib/db"
import { mailUser } from "@/lib/mail/guard"
import { mailStatus } from "@/lib/mail/service"
import { suggestContacts } from "@/lib/mail/contacts"
import type { Addr } from "@/lib/mail/compose"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { SYSTEM_USER_ID } from "@/lib/system-user"

export const runtime = "nodejs"

/** 작성 패널의 받는 사람 추천 — 내 최근 메일 300통의 상대와 옴니스 구성원. 본문은 읽지 않는다 */
export async function GET() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const [status, mails, members] = await Promise.all([
    mailStatus(me.id, me.email),
    prisma.mailMessage.findMany({
      where: { userId: me.id },
      orderBy: { date: "desc" },
      take: 300,
      select: { fromAddress: true, fromName: true, to: true, cc: true },
    }),
    prisma.user.findMany({
      where: { id: { not: SYSTEM_USER_ID }, ...ACTIVE_MEMBER_WHERE },
      select: { name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ])
  const contacts = suggestContacts(
    mails.map((m) => ({ ...m, to: m.to as unknown as Addr[], cc: m.cc as unknown as Addr[] })),
    members,
    status.address,
  )
  return NextResponse.json({ from: status.connected ? status.address : null, contacts }, { headers: { "Cache-Control": "no-store" } })
}
