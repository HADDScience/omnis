"use client"

import { useEffect, useRef, useState } from "react"
import { signIn } from "next-auth/react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowRight02Icon,
  Mail01Icon,
  MailAtSign01Icon,
  ShieldKeyIcon,
  WorkflowSquare08Icon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { PasswordInput } from "@/components/ui/password-input"
import { Spinner } from "@/components/ui/spinner"
import { DemoAccountsCard } from "@/components/layout/demo-accounts-card"
import { SOCIAL_LABEL, SocialMark, SocialSignInButton, type SocialProvider } from "@/components/auth/social-buttons"
import { apiUrl } from "@/lib/base-path"
import { RETURN_PARAM, passwordSetupPath, safeReturnPath } from "@/lib/login-return"
import { loginFailMessage } from "@/lib/login-attempts"

/**
 * 로그인 뒤 돌아갈 곳. 기본은 업무 화면이다.
 *
 * SSO(`/sso/authorize`)가 미로그인 사용자를 여기로 보낼 때 원래 요청을
 * `callbackUrl` 에 실어 둔다. 그 값을 무시하면 사내 도구에서 넘어온 사람이
 * 로그인만 하고 옴니스 업무 화면에 남겨져 왕복이 끊긴다.
 *
 * 보호된 화면(설문 공지 링크 등)도 로그아웃 상태면 프록시가 원래 주소를 여기에 실어 보낸다(2026-11-12).
 *
 * 같은 오리진의 절대 경로만 받는다 — `//evil.com` 과 `/\evil.com` 은 브라우저가
 * 다른 오리진으로 읽으므로, 그대로 넘기면 로그인 화면이 오픈 리다이렉트가 된다.
 */
function safeCallbackUrl(): string | null {
  if (typeof window === "undefined") return null
  // 규칙은 프록시 · 서버와 한 곳(lib/login-return.ts) — 탭 · 줄바꿈 · javascript: 까지 거부한다
  return safeReturnPath(new URLSearchParams(window.location.search).get(RETURN_PARAM))
}

/**
 * 사내 공통 로그인 화면.
 *
 * 이 화면은 Omnis 저장소 안에 있지만 **Omnis 의 화면이 아니다.** 허브·AI Alzheimer·
 * AI ECM 이 모두 여기로 넘어와 로그인하고 자기 자리로 돌아간다. 그래서 제품 로고와
 * "Sign in to Omnis" 를 걷고 회사 계정의 얼굴로 바꿨다.
 *
 * 계정 DB 가 이 배포에 붙어 있어 발급자가 여기일 뿐, 인증은 어느 한 제품의 것이 아니다.
 * 화면이 "Omnis 에 로그인해서 다른 걸 쓴다"고 말하면 사람들이 구조를 반대로 읽는다.
 *
 * 그러니 여기에 Omnis 로고나 Omnis 전용 문구를 다시 넣지 말 것. 제품 소개는 랜딩(/)의
 * 몫이다. 나중에 accounts 서브도메인이 생기면 이 화면이 그 주소로 간다.
 *
 * 주 경로는 회사(웍스) 메일 코드다(2026-12-21) — 이름 → 「회사 메일로 코드 받기」 → 6자리 → 로그인.
 * 가끔 들어오는 사람은 아이디 · 비밀번호를 잊는다. 메일은 늘 보니 코드가 가장 덜 막힌다.
 * 카카오 · 구글은 같은 화면에 두고, 비밀번호는 작은 「비밀번호로 로그인」 뒤로 뺐다.
 *
 * `?link=kakao|google` 은 연결 안 된 소셜로 들어온 길이다(lib/auth.ts signIn 콜백) — 「처음이시네요」.
 * 같은 코드 경로로 본인을 확인하고, 맞으면 서버가 그 소셜을 이 계정에 잇는다(서명 쿠키, lib/social-link-pending.ts).
 * 화면은 소셜 이름만 안다 — 소셜 이메일 · id 는 주소에도 화면에도 없다.
 */
export default function LoginPage() {
  const router = useRouter()
  // 주 경로는 코드, 비밀번호는 보조 — 주소는 바꾸지 않는다(새로고침하면 코드 화면)
  const [mode, setMode] = useState<"code" | "password">("code")
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [socials, setSocials] = useState<SocialProvider[]>([])
  const [social, setSocial] = useState<SocialProvider | null>(null)
  // 연결 안 된 소셜로 들어온 경우의 제공자(「처음이시네요」)
  const [linking, setLinking] = useState<SocialProvider | null>(null)
  const [codeSent, setCodeSent] = useState("")
  const [code, setCode] = useState("")
  const [codeLoading, setCodeLoading] = useState(false)
  const codeRef = useRef<HTMLInputElement>(null)

  async function requestCode() {
    setError("")
    if (!name.trim()) return setError("이름 또는 회사 이메일을 입력하세요.")
    setCodeLoading(true)
    const res = await fetch(apiUrl("/api/account/login-code"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: name }),
    }).catch(() => null)
    setCodeLoading(false)
    const body = (await res?.json().catch(() => null)) as { message?: string; error?: string } | null
    if (!res?.ok) return setError(body?.error ?? "코드를 보내지 못했습니다. 잠시 뒤 다시 시도하세요.")
    setMode("code")
    setCodeSent(body?.message ?? "등록된 계정이면 웍스 메일로 코드를 보냈습니다")
    setCode("")
    window.setTimeout(() => codeRef.current?.focus(), 0)
  }

  async function loginWithCode(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    setCodeLoading(true)
    const result = await signIn("login-code", { identifier: name, code, link: linking ? "1" : "", redirect: false })
    if (result?.error) {
      setCodeLoading(false)
      return setError(
        result.code?.startsWith("locked") ? loginFailMessage(result.code) : "코드가 올바르지 않거나 만료됐습니다. 새 코드를 받아 다시 시도하세요."
      )
    }
    // 본인 비밀번호가 없는 사람만 비밀번호를 만들고, 있으면 그 화면이 곧바로 돌아갈 곳으로 넘긴다
    window.location.assign(apiUrl(passwordSetupPath(safeCallbackUrl(), true)))
  }

  // 어떤 소셜이 켜져 있는지는 서버 설정이 정한다. 화면에 고정해 두면
  // 키를 넣지 않은 제공자 버튼이 떠서 누르면 깨진다.
  useEffect(() => {
    fetch(apiUrl("/api/auth/providers"))
      .then((r) => r.json())
      .then((all: Record<string, unknown>) =>
        setSocials((["google", "kakao"] as const).filter((p) => p in all))
      )
      .catch(() => setSocials([]))
  }, [])

  // 연결되지 않은 소셜로 들어온 경우 — 「처음이시네요」(link=…). 서명 키가 없을 때만 예전처럼 notlinked 로 온다.
  // useSearchParams 를 쓰면 이 페이지가 정적 프리렌더를 못 하므로 효과 안에서 직접 읽는다.
  useEffect(() => {
    const url = new URL(window.location.href)
    const link = url.searchParams.get("link")
    if (link === "kakao" || link === "google") setLinking(link)
    if (url.searchParams.get("error") === "notlinked") {
      setError("아직 옴니스 계정에 연결되지 않은 소셜 로그인입니다. 회사 메일 코드로 로그인해 주세요.")
      // 오류는 한 번만 보여준다. 주소에 남겨 두면 새로고침하거나
      // 자격 증명 로그인을 다시 시도할 때 소셜 로그인 오류가 되살아난다.
      url.searchParams.delete("error")
      window.history.replaceState(null, "", url.toString())
    }
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError("")
    setLoading(true)

    const result = await signIn("credentials", {
      name,
      password,
      redirect: false,
    })

    if (result?.error) {
      // 남은 횟수 · 잠금 시각은 서버가 code 에 싣는다(lib/login-attempts.ts). 5번 잠금은 그대로다
      setError(loginFailMessage(result.code))
      setLoading(false)
      return
    }

    const callbackUrl = safeCallbackUrl()
    if (callbackUrl) {
      // /sso/authorize 는 페이지가 아니라 라우트 핸들러(302)다. router.push 로는
      // 클라이언트 내비게이션이 걸려 리다이렉트를 못 따라가므로 통째로 이동한다.
      window.location.assign(callbackUrl)
      return
    }

    // 첫 화면은 옴니스 메신저다(mydocs/plans/2026-10-28-omnis-messenger-agent.md)
    router.push("/chat")
    router.refresh()
  }

  const LinkMark = linking ? SocialMark[linking] : null
  const pwFailed = mode === "password" && !!error

  return (
    <main className="grid h-dvh min-h-0 overflow-y-auto bg-background text-foreground lg:grid-cols-[minmax(0,1.05fr)_minmax(420px,0.95fr)]">
      <aside className="relative hidden overflow-hidden bg-[#0b1020] text-white lg:flex lg:h-full lg:flex-col lg:justify-between">
        <div className="absolute inset-0 bg-[linear-gradient(135deg,#0b1020_0%,#172554_46%,#4f46e5_100%)]" />
        <div className="absolute inset-0 opacity-25 [background-image:linear-gradient(rgba(255,255,255,0.12)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.12)_1px,transparent_1px)] [background-size:44px_44px]" />
        <div className="absolute right-[-120px] top-20 h-[360px] w-[360px] rounded-full border border-white/15" />
        <div className="absolute bottom-[-140px] left-[-100px] h-[420px] w-[420px] rounded-full border border-cyan-200/20" />
        <div className="absolute right-16 top-1/2 h-32 w-32 rotate-45 border border-white/15" />

        <div className="relative z-10 flex items-center gap-3 px-10 pt-10">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/20 bg-white/10 shadow-2xl shadow-black/20 backdrop-blur">
            <HugeiconsIcon icon={ShieldKeyIcon} size={22} />
          </div>
          <div className="leading-tight">
            <div className="text-[15px] font-semibold tracking-tight">HADD SCIENCE</div>
            <div className="font-mono text-[10px] text-white/58">Account</div>
          </div>
        </div>

        <div className="relative z-10 px-10 pb-14">
          <div className="mb-8 inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[11px] font-medium text-white/80 backdrop-blur">
            <HugeiconsIcon icon={WorkflowSquare08Icon} size={14} />
            Internal account
          </div>
          <h1 className="max-w-[560px] text-[44px] font-semibold leading-[1.05] tracking-normal xl:text-[56px]">
            계정 하나로
            <br />사내 도구 전부.
          </h1>
          <p className="mt-5 max-w-[480px] text-[15px] leading-7 text-white/70">
            HADD SCIENCE 의 사내 도구는 이 계정 하나를 함께 씁니다. 여기서 한 번 로그인하면
            어느 도구로 넘어가든 다시 묻지 않습니다.
          </p>

          <div className="mt-10 grid max-w-[520px] grid-cols-3 gap-3">
            {[
              ["Omnis", "자원 통합 관리"],
              ["AI Alzheimer", "분광 분석"],
              ["AI ECM", "조성 처방"],
            ].map(([title, caption]) => (
              <div key={title} className="rounded-lg border border-white/12 bg-white/8 p-3 backdrop-blur">
                <div className="text-[12px] font-semibold">{title}</div>
                <div className="mt-1 text-[10.5px] text-white/55">{caption}</div>
              </div>
            ))}
          </div>
        </div>
      </aside>

      <section className="relative flex min-h-full items-center justify-center overflow-hidden bg-[linear-gradient(180deg,#f8fafc_0%,#eef2ff_100%)] px-5 py-10 dark:bg-[linear-gradient(180deg,var(--background)_0%,#111111_100%)] sm:px-8">
        {/* 유리 카드 뒤에 비치는 빛 — 왼쪽 판(남색 · 보라)과 같은 색 */}
        <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-indigo-400/25 blur-3xl dark:bg-indigo-500/15" />
        <div aria-hidden className="pointer-events-none absolute -bottom-28 -left-20 h-80 w-80 rounded-full bg-cyan-300/25 blur-3xl dark:bg-cyan-400/10" />
        <div className="relative w-full max-w-[420px]">
          <div className="mb-9 flex items-center justify-between">
            <Link href="/" className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-lg shadow-primary/20">
                <HugeiconsIcon icon={ShieldKeyIcon} size={18} />
              </div>
              <div className="leading-tight">
                <div className="text-[14px] font-semibold tracking-tight">HADD SCIENCE</div>
                <div className="font-mono text-[9.5px] text-muted-foreground">Account</div>
              </div>
            </Link>
            <Link
              href="/"
              className="text-[12px] font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              랜딩으로
            </Link>
          </div>

          <div className="rounded-2xl border border-white/70 bg-white/65 p-6 shadow-[0_24px_60px_-28px_rgba(30,41,99,0.35)] backdrop-blur-xl dark:border-white/10 dark:bg-white/[0.04] sm:p-7">
            {linking && LinkMark ? (
              <div>
                <div className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-white/70 px-3 py-1.5 text-[11.5px] font-medium text-muted-foreground backdrop-blur dark:bg-white/5">
                  <LinkMark className="size-[14px]" />
                  {SOCIAL_LABEL[linking]}
                </div>
                <h1 className="mt-3 text-[28px] font-semibold leading-tight tracking-normal text-foreground">처음이시네요</h1>
                <p className="mt-2 text-[13.5px] leading-6 text-muted-foreground">
                  {SOCIAL_LABEL[linking]} 계정을 옴니스 계정에 연결합니다.
                </p>
              </div>
            ) : (
              <div>
                <h1 className="text-[28px] font-semibold leading-tight tracking-normal text-foreground">
                  HADD 계정으로 로그인
                </h1>
                <p className="mt-2 text-[13.5px] leading-6 text-muted-foreground">
                  사내 도구는 이 계정 하나를 함께 씁니다.
                </p>
              </div>
            )}

            <form
              onSubmit={mode === "password" ? handleSubmit : codeSent ? loginWithCode : (e) => { e.preventDefault(); void requestCode() }}
              aria-label={mode === "password" ? "비밀번호 로그인" : "회사 메일 코드 로그인"}
              className="mt-6 flex flex-col gap-4"
            >
              <div className="flex flex-col gap-2">
                <Label htmlFor="name" className="text-[12.5px] font-semibold text-foreground">
                  이름 또는 회사 이메일
                </Label>
                <div className="relative">
                  <HugeiconsIcon
                    icon={MailAtSign01Icon}
                    size={17}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    id="name"
                    type="text"
                    aria-label="이름"
                    autoComplete="username"
                    placeholder="홍길동 · name@haddscience.com"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value)
                      if (codeSent) setCodeSent("")
                    }}
                    required
                    className="h-12 rounded-lg border-border bg-white/90 pl-10 pr-3 text-[14px] shadow-sm placeholder:text-muted-foreground/60 dark:bg-input/30"
                  />
                </div>
              </div>

              {mode === "password" ? (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="password" className="text-[12.5px] font-semibold text-foreground">
                    비밀번호
                  </Label>
                  <PasswordInput
                    id="password"
                    lockIcon
                    autoComplete="current-password"
                    placeholder="비밀번호"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoFocus
                    className="h-12 rounded-lg border-border bg-white/90 text-[14px] shadow-sm placeholder:text-muted-foreground/70 dark:bg-input/30"
                  />
                </div>
              ) : codeSent ? (
                <div className="flex flex-col gap-2">
                  <p role="status" className="text-[12.5px] text-foreground">{codeSent}. 10분 동안 쓸 수 있습니다.</p>
                  <Label htmlFor="login-code" className="text-[12.5px] font-semibold text-foreground">로그인 코드</Label>
                  <Input
                    id="login-code"
                    ref={codeRef}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    placeholder="6자리"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="h-12 rounded-lg bg-white/90 text-center font-mono text-[20px] tracking-[0.4em] dark:bg-input/30"
                  />
                </div>
              ) : null}

              {error && (
                <div className="flex flex-col gap-2 rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2.5 text-[12.5px] text-destructive">
                  {/* alert 에는 오류 문장만 — 화면 읽기 · 잠금 시험(password-guard.spec)이 이 글자를 그대로 본다 */}
                  <p role="alert">{error}</p>
                  {/* 비밀번호가 틀리면 바로 다른 길을 권한다 — 잠금(5번)은 그대로 */}
                  {pwFailed && (
                    <div className="flex flex-wrap items-center gap-1.5 text-foreground">
                      <button
                        type="button"
                        onClick={() => {
                          setPassword("")
                          void requestCode()
                        }}
                        className="touch-target inline-flex items-center gap-1.5 rounded-md border border-border bg-white/90 px-2.5 py-1 text-[12px] font-semibold hover:bg-white dark:bg-white/10"
                      >
                        <HugeiconsIcon icon={Mail01Icon} size={14} aria-hidden />
                        회사 메일로 코드 받기
                      </button>
                      {socials.map((p) => {
                        const Mark = SocialMark[p]
                        return (
                          <button
                            key={p}
                            type="button"
                            disabled={social !== null}
                            onClick={() => {
                              setSocial(p)
                              signIn(p, { callbackUrl: safeCallbackUrl() ?? apiUrl("/chat") })
                            }}
                            className="touch-target inline-flex items-center gap-1.5 rounded-md border border-border bg-white/90 px-2.5 py-1 text-[12px] font-semibold hover:bg-white disabled:opacity-60 dark:bg-white/10"
                          >
                            <Mark className="size-[14px]" />
                            {SOCIAL_LABEL[p]}로 로그인
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}

              {mode === "password" ? (
                <Button
                  type="submit"
                  aria-label="로그인"
                  disabled={loading}
                  className="mt-1 h-12 w-full rounded-lg text-[14px] font-semibold shadow-lg shadow-primary/20"
                >
                  {loading ? <Spinner className="h-4 w-4" /> : null}
                  <span>{loading ? "로그인 중…" : "로그인"}</span>
                  {!loading ? <HugeiconsIcon icon={ArrowRight02Icon} size={16} /> : null}
                </Button>
              ) : codeSent ? (
                <div className="flex flex-col gap-2">
                  <Button type="submit" disabled={codeLoading || code.length !== 6} className="h-12 rounded-lg text-[14px] font-semibold shadow-lg shadow-primary/20">
                    {codeLoading ? <Spinner className="h-4 w-4" /> : null}
                    {linking ? "연결하고 로그인" : "코드로 로그인"}
                  </Button>
                  <button
                    type="button"
                    disabled={codeLoading}
                    onClick={() => void requestCode()}
                    className="touch-target self-center text-[12.5px] font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    코드 다시 받기
                  </button>
                </div>
              ) : (
                <Button type="submit" disabled={codeLoading} className="mt-1 h-12 w-full rounded-lg text-[14px] font-semibold shadow-lg shadow-primary/20">
                  {codeLoading ? <Spinner className="h-4 w-4" /> : <HugeiconsIcon icon={Mail01Icon} size={16} aria-hidden />}
                  회사 메일로 코드 받기
                </Button>
              )}
            </form>

            {!linking && (
              <>
                {socials.length > 0 && (
                  <div className="my-6 flex items-center gap-3">
                    <div className="h-px flex-1 bg-border" />
                    <span className="text-[11px] font-medium text-muted-foreground">또는</span>
                    <div className="h-px flex-1 bg-border" />
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  {socials.map((provider) => (
                    <SocialSignInButton
                      key={provider}
                      provider={provider}
                      disabled={social !== null}
                      pending={social === provider}
                      onClick={() => {
                        setSocial(provider)
                        signIn(provider, {
                          callbackUrl: safeCallbackUrl() ?? apiUrl("/chat"),
                        })
                      }}
                    />
                  ))}
                </div>

                <div className="mt-5 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setError("")
                      setMode((m) => (m === "code" ? "password" : "code"))
                    }}
                    className="touch-target text-[12.5px] font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    {mode === "code" ? "비밀번호로 로그인" : "회사 메일 코드로 로그인"}
                  </button>
                </div>
              </>
            )}

            {linking && (
              <div className="mt-5 text-center">
                <Link
                  href="/login"
                  onClick={() => setLinking(null)}
                  className="touch-target text-[12.5px] font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  연결하지 않고 돌아가기
                </Link>
              </div>
            )}
          </div>

          <p className="mt-6 text-center text-[12.5px] text-muted-foreground">
            계정 접근이 필요하면 관리자에게 요청하세요.{" "}
            <Link href="/" className="font-semibold text-primary underline-offset-4 hover:underline">
              서비스 소개 보기
            </Link>
          </p>

          <div className="mt-6">
            <DemoAccountsCard />
          </div>

          {/* 약관 · 개인정보 처리방침(app/(legal)) — 로그인 없이 열린다 */}
          <nav aria-label="약관" className="mt-8 flex justify-center gap-3 text-[11.5px] text-muted-foreground">
            <Link href="/terms" className="underline-offset-4 hover:text-foreground hover:underline">
              서비스 이용약관
            </Link>
            <span aria-hidden>·</span>
            <Link href="/privacy" className="font-semibold underline-offset-4 hover:text-foreground hover:underline">
              개인정보 처리방침
            </Link>
          </nav>
        </div>
      </section>
    </main>
  )
}
