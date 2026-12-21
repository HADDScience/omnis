import type { Metadata } from "next"
import Link from "next/link"
import { authWithIntern as auth } from "@/lib/auth"
import { passwordNoticeFor } from "@/lib/password-state"
import { ChangePasswordForm } from "@/components/auth/change-password-form"
import { ReturnNow } from "@/components/auth/return-now"
import { redirectToLogin } from "@/lib/login-redirect"
import { RETURN_PARAM, safeReturnPath } from "@/lib/login-return"

export const dynamic = "force-dynamic"
export const metadata: Metadata = { title: "비밀번호 — HADD SCIENCE" }

/**
 * 비밀번호 변경. 프로필 설정(/settings/profile)이나 임시 비밀번호 안내(components/auth/password-reset-notice.tsx)에서 들어온다.
 * 막지 않는다 — 임시 비밀번호여도 「나중에」 로 앱으로 돌아갈 수 있다(2026-11-06 핫픽스).
 *
 * 로그인 코드로 막 들어온 길(`from=code`)이면: 본인 비밀번호가 없는 사람만 여기서 만들고, 있는 사람은 곧바로 돌아갈 곳으로 간다(2026-12-21).
 * 만든 뒤에는 callbackUrl(SSO · 공지 링크 · 보던 화면)로 돌아간다 — 없으면 채팅.
 */
export default async function ChangePasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await auth()
  if (!session?.user?.id) return redirectToLogin()
  const sp = await searchParams
  const raw = sp[RETURN_PARAM]
  const returnTo = safeReturnPath(typeof raw === "string" ? raw : null)
  const notice = await passwordNoticeFor(session.user.id)
  const mustSet = notice.mustSet
  if (sp.from === "code" && !mustSet) return <ReturnNow to={returnTo} />
  const required = notice.pending

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-5 py-10">
      <div className="w-full max-w-[420px]">
        <h1 className="text-[24px] font-semibold leading-tight">{mustSet ? "비밀번호 만들기" : "비밀번호 변경"}</h1>
        <p className="mt-2 text-[13.5px] leading-6 text-muted-foreground">
          {mustSet
            ? `${session.user.name ?? ""} 님, 다음부터 쓸 비밀번호를 정해 주세요.`
            : required
            ? "관리자가 정해 준 임시 비밀번호를 쓰고 있습니다. 본인만 아는 비밀번호로 바꾸기를 권합니다."
            : `${session.user.name ?? ""} 계정의 비밀번호를 바꿉니다.`}
        </p>
        <div className="mt-6">
          <ChangePasswordForm required={required} mustSet={mustSet} returnTo={returnTo} />
        </div>
        {!mustSet && <Link
          href={required ? "/chat" : "/settings/profile"}
          className="touch-target mt-6 inline-block text-[12.5px] text-muted-foreground underline underline-offset-4"
        >
          {required ? "나중에" : "프로필 설정으로 돌아가기"}
        </Link>}
      </div>
    </main>
  )
}
