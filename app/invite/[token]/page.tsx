"use client"

import { useEffect, useState } from "react"
import { useParams } from "next/navigation"
import { signIn } from "next-auth/react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight02Icon, LockPasswordIcon, ShieldKeyIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { SocialSignInButton, SOCIAL_LABEL, type SocialProvider } from "@/components/auth/social-buttons"
import { apiUrl } from "@/lib/base-path"
import { passwordProblem } from "@/lib/password-policy"

/**
 * 초대 링크 — 미리 만든 계정의 비밀번호를 정하고 바로 로그인한다. 로그인 없이 열린다(lib/login-return.ts needsLogin 밖).
 * 받은 뒤에는 메신저로 간다 — 첫 안내(온보딩)는 (main) 이 이어서 띄운다. 인턴은 「/」 가 랜딩이라 /chat 으로 바로 보낸다.
 * 규칙 · 한 번만 쓰기: lib/invite.ts · app/api/invite/[token]/route.ts
 */
type Load = { state: "loading" } | { state: "gone"; message: string } | { state: "ready"; name: string; social: boolean }

const GONE = "쓸 수 없는 링크입니다. 링크를 보낸 분께 새 링크를 요청하세요."

export default function InvitePage() {
  const { token } = useParams<{ token: string }>()
  const [load, setLoad] = useState<Load>({ state: "loading" })
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [socials, setSocials] = useState<SocialProvider[]>([])
  const [social, setSocial] = useState<SocialProvider | null>(null)

  const api = apiUrl(`/api/invite/${encodeURIComponent(token)}`)

  useEffect(() => {
    let alive = true
    fetch(api, { cache: "no-store" })
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as { name?: string; social?: boolean; error?: string } | null
        if (!alive) return
        if (r.ok && body?.name) setLoad({ state: "ready", name: body.name, social: !!body.social })
        else setLoad({ state: "gone", message: body?.error ?? GONE })
      })
      .catch(() => alive && setLoad({ state: "gone", message: "링크를 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요." }))
    return () => {
      alive = false
    }
  }, [api])

  // 소셜은 서버에 켜진 것만(로그인 화면과 같은 방식)
  const socialOn = load.state === "ready" && load.social
  useEffect(() => {
    if (!socialOn) return
    fetch(apiUrl("/api/auth/providers"))
      .then((r) => r.json())
      .then((all: Record<string, unknown>) => setSocials((["google", "kakao"] as const).filter((p) => p in all)))
      .catch(() => setSocials([]))
  }, [socialOn])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (load.state !== "ready") return
    setError("")
    const problem = passwordProblem(password)
    if (problem) return setError(problem)
    if (password !== confirm) return setError("두 비밀번호가 다릅니다.")
    setBusy(true)
    const res = await fetch(api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    }).catch(() => null)
    const body = (await res?.json().catch(() => null)) as { name?: string; error?: string } | null
    if (!res?.ok || !body?.name) {
      setBusy(false)
      if (res?.status === 404) return setLoad({ state: "gone", message: body?.error ?? GONE })
      return setError(body?.error ?? "저장하지 못했습니다. 잠시 뒤 다시 시도하세요.")
    }
    const signed = await signIn("credentials", { name: body.name, password, redirect: false })
    // 비밀번호는 이미 정해졌다 — 로그인만 실패했으면 로그인 화면에서 다시 들어오면 된다
    window.location.assign(apiUrl(signed?.error ? "/login" : "/chat"))
  }

  async function withSocial(provider: SocialProvider) {
    setError("")
    setSocial(provider)
    const res = await fetch(api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ social: provider }),
    }).catch(() => null)
    if (!res?.ok) {
      setSocial(null)
      const body = (await res?.json().catch(() => null)) as { error?: string } | null
      if (res?.status === 404) return setLoad({ state: "gone", message: body?.error ?? GONE })
      return setError(body?.error ?? "연결하지 못했습니다. 잠시 뒤 다시 시도하세요.")
    }
    await signIn(provider, { callbackUrl: apiUrl("/chat") })
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[linear-gradient(180deg,#ffffff_0%,#f8fafc_100%)] px-5 py-10 text-foreground dark:bg-[linear-gradient(180deg,var(--background)_0%,#111111_100%)] sm:px-8">
      <div className="w-full max-w-[420px]">
        <div className="mb-9 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-lg shadow-primary/20">
            <HugeiconsIcon icon={ShieldKeyIcon} size={18} aria-hidden />
          </div>
          <div className="leading-tight">
            <div className="text-[14px] font-semibold tracking-tight">HADD SCIENCE</div>
            <div className="font-mono text-[9.5px] text-muted-foreground">Account</div>
          </div>
        </div>

        {load.state === "loading" && (
          <div role="status" aria-label="링크 확인 중" className="flex justify-center py-16">
            <Spinner className="h-5 w-5" />
          </div>
        )}

        {load.state === "gone" && (
          <p role="alert" className="rounded-lg border border-border bg-muted/40 px-4 py-4 text-[14px] leading-6 text-foreground">
            {load.message}
          </p>
        )}

        {load.state === "ready" && (
          <>
            <h1 className="text-[28px] font-semibold leading-tight tracking-normal text-foreground">{load.name} 님, 반갑습니다</h1>

            <form onSubmit={submit} className="mt-8 flex flex-col gap-4">
              {/* 비밀번호 관리자가 이 계정의 이름으로 저장하게 */}
              <input type="text" name="username" autoComplete="username" value={load.name} readOnly hidden />
              {(
                [
                  ["invite-password", "비밀번호", password, setPassword],
                  ["invite-confirm", "비밀번호 확인", confirm, setConfirm],
                ] as const
              ).map(([id, label, value, set]) => (
                <div key={id} className="flex flex-col gap-2">
                  <Label htmlFor={id} className="text-[12.5px] font-semibold text-foreground">
                    {label}
                  </Label>
                  <div className="relative">
                    <HugeiconsIcon
                      icon={LockPasswordIcon}
                      size={17}
                      aria-hidden
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                    />
                    <Input
                      id={id}
                      type="password"
                      autoComplete="new-password"
                      value={value}
                      onChange={(e) => set(e.target.value)}
                      required
                      className="h-12 rounded-lg border-border bg-white pl-10 pr-3 text-[14px] shadow-sm dark:bg-input/30"
                    />
                  </div>
                </div>
              ))}

              {error && (
                <p role="alert" className="rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2.5 text-[12.5px] text-destructive">
                  {error}
                </p>
              )}

              <Button
                type="submit"
                disabled={busy || social !== null}
                className="mt-1 h-12 w-full rounded-lg text-[14px] font-semibold shadow-lg shadow-primary/20"
              >
                {busy ? <Spinner className="h-4 w-4" /> : null}
                <span>시작하기</span>
                {!busy ? <HugeiconsIcon icon={ArrowRight02Icon} size={16} aria-hidden /> : null}
              </Button>
            </form>

            {socials.length > 0 && (
              <>
                <div className="my-7 flex items-center gap-3">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-[11px] font-medium text-muted-foreground">또는</span>
                  <div className="h-px flex-1 bg-border" />
                </div>
                <div className="flex flex-col gap-2.5">
                  {socials.map((p) => (
                    <SocialSignInButton
                      key={p}
                      provider={p}
                      label={`${SOCIAL_LABEL[p]}로 시작하기`}
                      disabled={busy || social !== null}
                      pending={social === p}
                      onClick={() => void withSocial(p)}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </main>
  )
}
