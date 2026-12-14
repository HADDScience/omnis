import { notFound } from "next/navigation"
import { authWithIntern as auth } from "@/lib/auth"
import { redirectToLogin } from "@/lib/login-redirect"
import { listThreads, mailStatus } from "@/lib/mail/service"
import { MailApp } from "@/components/mail/mail-app"
import { mailUserById } from "@/lib/mail/guard"

export const dynamic = "force-dynamic"

// 메일 탭(웍스 메일) — 본인 메일만. 인턴 · 만료 계정은 여기서 끊는다(layout 의 redirect 와 page 는 함께 그려져 page 가 스스로 막는다)
// 가져와 둔 목록은 이 응답에 실어 첫 화면에 바로 그린다 — 새 메일은 화면이 뜬 뒤 뒤에서 가져온다
export default async function MailPage() {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return redirectToLogin()
  // 직원이 아니거나 메일 탭 대상(mail.users)이 아니면 없는 화면
  const me = await mailUserById(userId)
  if (!me) notFound()
  const [s, threads] = await Promise.all([mailStatus(userId, me.email), listThreads(userId)])
  return <MailApp initial={{ connected: s.connected, address: s.address, addressSource: s.addressSource }} initialThreads={s.connected ? threads : null} />
}
