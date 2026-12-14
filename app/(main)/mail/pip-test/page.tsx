import { notFound } from "next/navigation"
import { authWithIntern as auth } from "@/lib/auth"
import { principalFor } from "@/lib/access/principal"
import { redirectToLogin } from "@/lib/login-redirect"
import { mailAllowed } from "@/lib/mail/access-server"
import { PipTest } from "@/components/mail/pip-test"

export const dynamic = "force-dynamic"

// PiP 시험 — 메일 탭 대상자만(components/mail/pip-test.tsx)
export default async function Page() {
  const session = await auth()
  const userId = session?.user?.id
  if (!userId) return redirectToLogin()
  if ((await principalFor(userId)).kind !== "staff") notFound()
  if (!(await mailAllowed(userId))) notFound()
  return <PipTest />
}
