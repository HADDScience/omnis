"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Mail01Icon, LinkSquare02Icon, Copy01Icon, Tick02Icon, Add01Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"

/** 웍스의 외부 앱 비밀번호 발급 화면 — 웍스는 X-Frame-Options SAMEORIGIN 이라 iframe 으로 열 수 없다 */
export const WORKS_APP_PASSWORD_URL = "https://common.worksmobile.com/security-settings/app-password"
/** 웍스에 적을 앱 이름 */
export const MAIL_APP_NAME = "옴니스"
/** 웍스 화면은 1000px 보다 좁으면 왼쪽 글이 잘리고 가로 스크롤이 생긴다 */
const ISSUER_MIN_WIDTH = 1000
/** 새 탭에서 돌아왔을 때(폰은 탭이 다시 읽힐 수 있다) 같은 단계를 보여 주려고 남겨 둔다 */
const STATE_KEY = "omnis:mail-connect"

/**
 * PC 는 화면 오른쪽에 웍스가 잘리지 않는 폭(1000px 이상)으로 띄워, 왼쪽 칸의 단계 안내가 보이게 둔다.
 * 화면이 그보다 좁거나 폰이면 새 탭.
 */
function openIssuer() {
  const wide = window.matchMedia("(min-width: 768px)").matches
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number }
  if (!wide || scr.availWidth < ISSUER_MIN_WIDTH) {
    window.open(WORKS_APP_PASSWORD_URL, "_blank", "noopener")
    return
  }
  const w = Math.max(ISSUER_MIN_WIDTH, Math.min(1100, scr.availWidth - 440))
  const h = Math.min(860, scr.availHeight - 40)
  const left = (scr.availLeft ?? 0) + scr.availWidth - w
  const top = (scr.availTop ?? 0) + 20
  window.open(WORKS_APP_PASSWORD_URL, "works-app-password", `popup=yes,width=${w},height=${h},left=${left},top=${top},noopener`)
}

type Saved = { address: string; opened: boolean; copied: boolean }

function load(): Saved | null {
  try {
    const raw = sessionStorage.getItem(STATE_KEY)
    return raw ? (JSON.parse(raw) as Saved) : null
  } catch {
    return null
  }
}

/** 웍스 화면의 버튼을 흉내 낸 작은 그림 — 로고 · 상표는 쓰지 않는다 */
function Mock({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span aria-hidden className={cn("pointer-events-none mx-1 inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 align-middle text-[12px] font-semibold select-none", className)}>
      {children}
    </span>
  )
}

function Step({ n, active, done, children }: { n: number; active: boolean; done: boolean; children: ReactNode }) {
  return (
    <li data-mail-step={n} aria-current={active ? "step" : undefined} className={cn("flex min-h-[44px] items-center gap-2.5 rounded-2xl px-2.5 py-1 transition-colors", active && "glass")}>
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-bold",
          done ? "bg-primary/15 text-primary" : active ? "bg-primary text-primary-foreground" : "bg-foreground/10 text-muted-foreground",
        )}
      >
        {done ? <HugeiconsIcon icon={Tick02Icon} size={14} aria-hidden /> : n}
      </span>
      <div className="flex min-w-0 flex-1 items-center justify-between gap-2 text-[13.5px] leading-snug">{children}</div>
    </li>
  )
}

/** 처음 메일 탭 — 웍스에서 할 일 다섯 단계 · 주소 · 붙여 넣기 · 연결. 붙여 넣으면 바로 시험 접속한다 */
export function MailConnect({ defaultAddress, onConnected }: { defaultAddress: string; onConnected: () => void }) {
  const [address, setAddress] = useState(defaultAddress)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [copied, setCopied] = useState(false)
  const [returned, setReturned] = useState(false)
  const [offerPaste, setOfferPaste] = useState(false)
  const busyRef = useRef(false)
  const copiedRef = useRef(false)
  useEffect(() => {
    copiedRef.current = copied
  }, [copied])

  // 새 탭에서 돌아와 페이지가 다시 읽혔으면 하던 단계를 되살린다
  useEffect(() => {
    const s = load()
    if (!s) return
    if (s.address) setAddress(s.address)
    setCopied(s.copied)
    if (s.opened) {
      setOpened(true)
      setReturned(s.copied)
      setOfferPaste(true)
    }
  }, [])

  useEffect(() => {
    if (!opened && !copied) return
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify({ address, opened, copied } satisfies Saved))
    } catch {}
  }, [address, opened, copied])

  // 웍스 창 · 탭에서 옴니스로 돌아오면 붙여넣기 단추를 꺼내 둔다
  useEffect(() => {
    if (!opened) return
    const back = () => {
      if (document.visibilityState !== "visible") return
      setOfferPaste(true)
      // 앱 이름을 복사하러 잠깐 온 것과 구분한다 — 복사한 뒤에 돌아와야 5단계
      if (copiedRef.current) setReturned(true)
    }
    window.addEventListener("focus", back)
    document.addEventListener("visibilitychange", back)
    return () => {
      window.removeEventListener("focus", back)
      document.removeEventListener("visibilitychange", back)
    }
  }, [opened])

  async function connect(pw = password) {
    if (!pw.trim() || !address.trim() || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(apiUrl("/api/mail/connect"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: address.trim(), password: pw.trim() }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setError(data.error ?? "연결하지 못했습니다")
        return
      }
      setPassword("")
      try {
        sessionStorage.removeItem(STATE_KEY)
      } catch {}
      onConnected()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function copyName() {
    try {
      await navigator.clipboard.writeText(MAIL_APP_NAME)
      setCopied(true)
    } catch {}
  }

  /** 클립보드를 읽어 바로 연결 시험. 권한이 거절되면 칸을 그대로 둔다 */
  async function pasteAndConnect() {
    let text = ""
    try {
      text = (await navigator.clipboard.readText()).trim()
    } catch {
      return
    }
    if (!text) return
    setPassword(text)
    void connect(text)
  }

  // 지금 할 단계 — 열기 전 1, 열었으면 2(앱 이름), 복사했으면 3·4, 옴니스로 돌아오면 5
  const at = !opened ? 1 : returned ? 5 : copied ? 3 : 2

  return (
    <div data-mail-connect className="flex min-h-0 flex-1 overflow-y-auto p-4">
      <div className="glass m-auto w-full max-w-[400px] rounded-3xl p-5">
        <div className="flex items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <HugeiconsIcon icon={Mail01Icon} size={22} aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="text-[18px] font-bold">웍스 메일 연결</h2>
            <p className="text-[12.5px] text-muted-foreground">웍스에서 외부 앱 비밀번호를 만들어 붙여 넣습니다</p>
          </div>
        </div>

        <Button
          type="button"
          data-mail-open-issuer
          variant={opened ? "outline" : "default"}
          className="mt-4 h-[44px] w-full justify-between rounded-xl text-[14px]"
          onClick={() => {
            openIssuer()
            setOpened(true)
            setReturned(false)
          }}
        >
          {opened ? "웍스 화면 다시 열기" : "웍스 비밀번호 화면 열기"}
          <HugeiconsIcon icon={LinkSquare02Icon} size={16} aria-hidden />
        </Button>

        <ol data-mail-steps aria-label="웍스에서 할 일" className="mt-3 flex flex-col gap-0.5">
          <Step n={1} active={at === 1} done={opened}>
            <span>
              <Mock className="ml-0 border border-foreground/15 bg-background text-foreground">
                <HugeiconsIcon icon={Add01Icon} size={12} aria-hidden />새 비밀번호 생성
              </Mock>
              누르기
            </span>
          </Step>
          <Step n={2} active={at === 2} done={copied}>
            <span>
              앱 이름에 <b>{MAIL_APP_NAME}</b> 입력
            </span>
            <button
              type="button"
              data-mail-copy-name
              onClick={() => void copyName()}
              aria-label={copied ? `앱 이름 ${MAIL_APP_NAME} 복사됨` : `앱 이름 ${MAIL_APP_NAME} 복사`}
              className="-my-1 flex h-[44px] shrink-0 items-center"
            >
              <span className={cn("glass flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold", copied && "text-primary")}>
                <HugeiconsIcon icon={copied ? Tick02Icon : Copy01Icon} size={14} aria-hidden />
                {copied ? "복사됨" : "복사"}
              </span>
            </button>
          </Step>
          <Step n={3} active={at === 3} done={returned}>
            <span>
              <Mock className="ml-0 bg-[#2a73e8] text-white">비밀번호 생성</Mock>
              누르기
            </span>
          </Step>
          <Step n={4} active={at === 3} done={returned}>
            <span>
              나온 비밀번호
              <Mock className="border border-foreground/15 bg-background font-mono tracking-wider text-muted-foreground">
                ••••••
                <HugeiconsIcon icon={Copy01Icon} size={12} aria-hidden />
              </Mock>
              복사
            </span>
          </Step>
          <Step n={5} active={at === 5} done={false}>
            <span>아래 칸에 붙여 넣기</span>
          </Step>
        </ol>

        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void connect()
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mail-address" className="text-[12.5px] text-muted-foreground">메일 주소</Label>
            <Input id="mail-address" type="email" autoComplete="email" value={address} onChange={(e) => setAddress(e.target.value)} className="h-[44px] rounded-xl text-[14px]" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mail-app-password" className="text-[12.5px] text-muted-foreground">외부 앱 비밀번호</Label>
            <div className="relative">
              <Input
                id="mail-app-password"
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onFocus={() => setOfferPaste(true)}
                // 붙여 넣으면 바로 시험 접속
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text")
                  if (pasted.trim()) {
                    e.preventDefault()
                    setPassword(pasted.trim())
                    void connect(pasted)
                  }
                }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "mail-connect-error" : undefined}
                className={cn("h-[44px] rounded-xl text-[14px]", offerPaste && "pr-[100px]")}
              />
              {offerPaste && (
                <button
                  type="button"
                  data-mail-paste
                  disabled={busy}
                  // 칸의 포커스를 뺏지 않는다
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void pasteAndConnect()}
                  className="absolute top-1/2 right-0.5 flex h-[44px] -translate-y-1/2 items-center px-1 disabled:opacity-50"
                >
                  <span className="glass flex h-8 items-center rounded-full px-3.5 text-[13px] font-semibold text-primary">붙여넣기</span>
                </button>
              )}
            </div>
          </div>
          {error && (
            <p id="mail-connect-error" role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || !password.trim() || !address.trim()} className="mt-1 h-[44px] rounded-xl text-[14px]">
            {busy ? <Spinner /> : "연결"}
          </Button>
        </form>
      </div>
    </div>
  )
}
