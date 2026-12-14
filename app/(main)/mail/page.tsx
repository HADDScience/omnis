import { notFound } from "next/navigation"
import { authWithIntern as auth } from "@/lib/auth"
import { principalFor } from "@/lib/access/principal"
import { redirectToLogin } from "@/lib/login-redirect"
import { prisma } from "@/lib/db"
import { mailStatus } from "@/lib/mail/service"
import { MailApp } from "@/components/mail/mail-app"

export const dynamic = "force-dynamic"

// 메일 탭(웍스 메일) — 본인 메일만. 인턴 · 만료 계정은 여기서 끊는다(layout 의 redirect 와 page 는 함께 그려져 page 가 스스로 막는다)
export default async function MailPage() {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return redirectToLogin()
  if ((await principalFor(userId)).kind !== "staff") notFound()
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } })
  const s = await mailStatus(userId, me?.email ?? null)
  return <MailApp initial={{ connected: s.connected, address: s.address, addressSource: s.addressSource }} />
}
