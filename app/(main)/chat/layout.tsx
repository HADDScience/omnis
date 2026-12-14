import { authWithIntern as auth } from "@/lib/auth"
import { MessengerShell } from "@/components/messenger/messenger-shell"
import { redirectToLogin } from "@/lib/login-redirect"
import { mailAllowed } from "@/lib/mail/access-server"

// 옴니스 메신저 — 첫 화면(mydocs/plans/2026-10-28-omnis-messenger-agent.md 2단계).
// 목록은 이 레이아웃이 한 번 그리고, 방을 옮겨 다녀도 그대로 둔다(스크롤 · 불러온 목록이 유지된다).
export default async function ChatLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  if (!session?.user?.id) return redirectToLogin()
  // 메일 탭은 직원만 — 인턴 목록에는 「채팅 / 메일」 전환이 없다
  // 메일 탭 대상(mail.users)인 직원만 — 아니면 목록에 「채팅 / 메일」 전환이 없다
  const mail = await mailAllowed(session.user.id)
  return <MessengerShell userId={session.user.id} mail={mail}>{children}</MessengerShell>
}
