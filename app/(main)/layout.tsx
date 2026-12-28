import { Suspense } from "react"
import { mailAllowed } from "@/lib/mail/access-server"
import { authWithIntern } from "@/lib/auth"
import { headers } from "next/headers"
import { BASE_PATH } from "@/lib/base-path"
import { RETURN_HEADER, passwordSetupPath } from "@/lib/login-return"
import { INTERN_HOME, internPageAllowed } from "@/lib/access/intern-policy"
import { prisma } from "@/lib/db"
import { FloatingNav } from "@/components/layout/floating-nav"
import { MailComposeHost } from "@/components/mail/compose-host"
import { CurrentUserProvider } from "@/components/layout/current-user"
import { MainWithChat } from "@/components/layout/main-with-chat"
import { RightPanelProvider } from "@/components/layout/right-panel-context"
import { OnboardingProvider } from "@/components/onboarding/onboarding-provider"
import { surveyEntryShownFor } from "@/lib/ai-survey/access-server"
import { isHrReviewer } from "@/lib/hr/reviewers"
import { currentOnboardingVersion } from "@/lib/onboarding-version-store"
import { PwaRegister } from "@/components/pwa-register"
import { PushPresence } from "@/components/push-presence"
import { AppNudge } from "@/components/layout/app-nudge"
import { UiMetrics } from "@/components/layout/ui-metrics"
import { LargeUploadStatus } from "@/components/layout/large-upload-status"
import { RoomDownloadStatus } from "@/components/layout/room-download-status"
import { passwordNoticeFor } from "@/lib/password-state"
import { redirect } from "next/navigation"
import { PasswordResetNotice } from "@/components/auth/password-reset-notice"
import { AppSplash } from "@/components/layout/app-splash"
import { redirectToLogin } from "@/lib/login-redirect"
import { NavCollapseRoot } from "@/components/layout/nav-collapse"
import { navCollapsedFrom } from "@/lib/nav-collapse"
import { SessionExpiryWatch } from "@/components/layout/session-expiry-watch"

/**
 * 셸 바깥은 아무것도 기다리지 않는다 — 첫 HTML 조각(루트 레이아웃 + 스플래시)이 곧장 나가고, 세션 · 사용자 정보를 읽는
 * 셸(MainShell)은 뒤따라 흘려보낸다. 예전에는 이 읽기가 끝나야 응답의 첫 바이트가 나갔다 — 콜드 스타트 · DB 깨우기와 겹치면
 * 운영 첫 응답이 3초를 넘었다(2026-11-12 실측), 그동안 홈 화면 앱은 빈 화면이었다. 로그인하지 않았으면 셸이 /login 으로 보낸다
 * (첫 조각이 이미 나간 뒤라 Next 가 클라이언트에서 옮긴다).
 */
export default function MainLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<AppSplash />}>
      <MainShell>{children}</MainShell>
    </Suspense>
  )
}

async function MainShell({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await authWithIntern()

  if (!session?.user) {
    return redirectToLogin()
  }
  // 인턴 — 연 화면(INTERN_PAGES)이 아니면 채팅으로. 경로는 proxy 가 실어 준 머리에서 읽는다(없으면 막는다).
  // 역할은 jwt 콜백이 요청마다 DB 에서 다시 읽은 값이라 역할을 바꾸면 다음 화면부터 먹는다
  const intern = (session.user as { role?: string }).role === "INTERN"
  if (intern) {
    const back = (await headers()).get(RETURN_HEADER)
    const path = back ? (BASE_PATH && back.startsWith(BASE_PATH) ? back.slice(BASE_PATH.length) : back).split("?")[0] : null
    // 머리가 없으면(proxy 를 안 거친 요청) 판단하지 않는다 — 채팅으로 보내면 채팅 자신도 다시 보내 돌기 때문. 화면 · API 의 auth() 가 인턴을 막는다
    if (path !== null && !internPageAllowed(path)) redirect(INTERN_HOME)
  }

  const [onboarding, onboardingCurrent] = await Promise.all([
    prisma.user.findFirst({
      where: { id: session.user.id, isActive: true },
      select: { onboardingVideoSeenAt: true, onboardingCompletedAt: true, onboardingVersion: true, workspaceLayout: true },
    }),
    currentOnboardingVersion(),
  ])
  if (!onboarding) return redirectToLogin()
  // 관리자가 정해 준 비밀번호를 쓰는 동안에는 바꾸라고 권한다. 막지는 않는다(2026-11-06 핫픽스).
  // 「나중에」 7일 동안은 안내만 숨기고 마이 진입점의 경고 점은 남긴다(2026-11-11, lib/password-notice.ts)
  const password = await passwordNoticeFor(session.user.id as string)
  // 메일 탭 대상(mail.users) — 아니면 nav 의 「채팅」 칸이 메일로 바뀌지 않는다
  const mail = await mailAllowed(session.user.id as string)
  // 채용 담당 — 아카이브에 지원서함 탭이 보인다(인턴은 담당이 될 수 없다고 보지 않고 그대로 묻는다 — 화면 · API 가 다시 막는다)
  const hrReviewer = await isHrReviewer(session.user.id as string)
  // 본인 비밀번호가 없는 사람이 로그인 코드로 들어왔으면 비밀번호부터 — 만든 뒤 원래 주소로 돌아온다(lib/password-notice.ts)
  if (password.mustSet) redirect(passwordSetupPath((await headers()).get(RETURN_HEADER)))

  return (
    // 사이드바 대신 떠 있는 nav(mydocs/plans/2026-10-28-floating-nav.md). 셸은 화면 높이 그대로 한 칸이다
    // PC nav 접힘은 사람별 저장값을 여기서 읽어 첫 화면부터 맞춘다(lib/nav-collapse.ts)
    <NavCollapseRoot initial={navCollapsedFrom(onboarding.workspaceLayout)} className="flex min-h-[calc(var(--app-vh)-var(--demo-banner-height,0px))] w-full">
      <PwaRegister />
      <PushPresence />
      <SessionExpiryWatch />
      <CurrentUserProvider name={session.user.name ?? null} passwordPending={password.pending} intern={intern} userId={session.user.id as string} mail={mail} hrReviewer={hrReviewer}>
        <RightPanelProvider userId={session.user.id as string}>
        <OnboardingProvider key={session.user.id} survey={await surveyEntryShownFor(session.user.id)} currentVersion={onboardingCurrent} initialState={{
          onboardingVideoSeenAt: onboarding.onboardingVideoSeenAt?.toISOString() ?? null,
          onboardingCompletedAt: onboarding.onboardingCompletedAt?.toISOString() ?? null,
          onboardingVersion: onboarding.onboardingVersion,
        }}>
        <main className="relative flex w-full flex-1 flex-col bg-background">
          <MainWithChat currentUserId={session.user.id as string}>
            {children}
          </MainWithChat>
        </main>
        <FloatingNav />
        <MailComposeHost />
        {/* 앱 설치 · 기기 알림 권유 — 사용 안내가 끝난 뒤에만 뜬다 */}
        <AppNudge />
        {password.showNotice && <PasswordResetNotice />}
        <UiMetrics userId={session.user.id as string} />
        <LargeUploadStatus />
        <RoomDownloadStatus />
        </OnboardingProvider>
        </RightPanelProvider>
      </CurrentUserProvider>
    </NavCollapseRoot>
  )
}
