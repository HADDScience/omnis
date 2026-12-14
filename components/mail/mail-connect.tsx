"use client"

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react"
import { createPortal } from "react-dom"
import { HugeiconsIcon } from "@hugeicons/react"
import { Mail01Icon, LinkSquare02Icon, Copy01Icon, Tick02Icon, Add01Icon, ArrowLeft01Icon } from "@hugeicons/core-free-icons"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/ui/password-input"
import { prepareVideoPip, type VideoPip } from "./step-video-pip"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import {
  LAST_STEP,
  MAIL_APP_NAME,
  PIP_SIZE,
  STATE_KEY,
  STEPS,
  WORKS_APP_PASSWORD_URL,
  canUsePip,
  issuerTarget,
  looksLikeAppPassword,
  parseSaved,
  type StepId,
} from "@/lib/mail/connect-steps"


type PipApi = { requestWindow: (o: { width: number; height: number }) => Promise<Window>; window: Window | null }
const pipApi = () => (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture

/** PC 팝업으로 웍스 화면을 연다. 손잡이는 받아 두었다가 연결되면 닫는다(opener 는 끊는다) */
function openWorksPopup(from: Window, features: string): Window | null {
  const popup = from.open(WORKS_APP_PASSWORD_URL, "works-app-password", features)
  if (popup) {
    try {
      popup.opener = null
    } catch {}
  }
  return popup
}

/** 웍스 화면 링크 — 폰은 이 링크 그대로 새 탭(브라우저가 막지 않는 사용자 이동), PC 는 클릭에서 팝업으로 바꿔 연다 */
const issuerLink = { href: WORKS_APP_PASSWORD_URL, target: "_blank", rel: "noopener noreferrer" } as const

/** 안내 창에 옴니스 스타일 · 테마를 옮긴다(MDN 권장 방식 — 같은 출처 규칙은 복사, 아니면 링크) */
function copyStyles(pip: Window) {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const style = pip.document.createElement("style")
      style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join("")
      pip.document.head.appendChild(style)
    } catch {
      if (!sheet.href) continue
      const link = pip.document.createElement("link")
      link.rel = "stylesheet"
      link.href = sheet.href
      pip.document.head.appendChild(link)
    }
  }
  pip.document.documentElement.className = document.documentElement.className
  pip.document.documentElement.style.cssText = document.documentElement.style.cssText
  pip.document.title = "웍스 메일 연결"
  pip.document.body.className = "bg-background text-foreground antialiased"
}

/** 웍스 화면의 버튼을 흉내 낸 작은 그림 — 로고 · 화면 캡처는 쓰지 않는다 */
function StepPicture({ id }: { id: StepId }) {
  if (id === "paste") return null
  return (
    <div aria-hidden data-mail-step-picture className="pointer-events-none mt-3 flex h-[72px] items-center justify-center rounded-2xl border border-foreground/10 bg-foreground/[0.03] select-none">
      {id === "create" && (
        <span className="inline-flex h-8 items-center gap-1 rounded-md border border-foreground/20 bg-background px-3 text-[12.5px] font-semibold text-foreground shadow-sm">
          <HugeiconsIcon icon={Add01Icon} size={13} />새 비밀번호 생성
        </span>
      )}
      {id === "name" && (
        <span className="flex w-[220px] flex-col gap-1 text-left">
          <span className="text-[11px] text-muted-foreground">앱 이름</span>
          <span className="flex h-8 items-center rounded-md border-2 border-[#2a73e8] bg-background px-2 text-[13px] text-foreground">
            {MAIL_APP_NAME}
            <span className="ml-px h-4 w-px animate-pulse bg-foreground" />
          </span>
        </span>
      )}
      {id === "generate" && <span className="inline-flex h-8 items-center rounded-md bg-[#2a73e8] px-4 text-[12.5px] font-semibold text-white shadow-sm">비밀번호 생성</span>}
      {id === "copy" && (
        <span className="inline-flex h-8 items-center gap-2 rounded-md border border-foreground/20 bg-background px-3 font-mono text-[13px] tracking-widest text-muted-foreground">
          ●●●● ●●●● ●●●●
          <HugeiconsIcon icon={Copy01Icon} size={14} className="text-foreground" />
        </span>
      )}
    </div>
  )
}

const SHORT: Record<StepId, string> = { create: "새 비밀번호", name: "앱 이름", generate: "생성", copy: "복사", paste: "연결" }

interface GuideProps {
  win: Window
  step: number
  copied: boolean
  issuerBlocked: boolean
  address: string
  /** 전에 연결에 성공한 주소 — 칸 대신 한 줄로 보여 주고 「바꾸기」 로만 고친다 */
  addressLocked: boolean
  onUnlockAddress: () => void
  password: string
  busy: boolean
  error: string | null
  inPip?: boolean
  onStep: (n: number) => void
  onCopyName: (win: Window) => void
  onOpenWorks: (e: MouseEvent<HTMLAnchorElement>, win: Window) => void
  onAddress: (v: string) => void
  onPassword: (v: string) => void
  onConnect: (pw?: string) => void
  onPaste: (win: Window) => void
  /** 폰 동영상 PiP 안내 — off(이 기기에선 못 씀) · closed · open */
  videoPip?: "off" | "closed" | "open"
  onVideoPip?: () => void
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" aria-label="이전 단계" className="h-[44px] w-[44px] shrink-0 rounded-xl p-0" onClick={onClick}>
      <HugeiconsIcon icon={ArrowLeft01Icon} size={18} aria-hidden />
    </Button>
  )
}

/** 지금 단계 카드 하나 — 진행 점 · 끝낸 단계는 체크만 · 「했어요」. 마지막 단계에서 붙여 넣고 연결한다 */
function GuideCard(p: GuideProps) {
  const cur = STEPS[p.step]
  const last = p.step === LAST_STEP
  return (
    <div data-mail-guide data-step={cur.id} className={cn("glass w-full rounded-3xl", p.inPip ? "p-4" : "p-5")}>
      <div className="flex items-center justify-between gap-2">
        <div role="progressbar" aria-label="웍스 연결 단계" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={p.step + 1} className="flex items-center gap-1.5">
          {STEPS.map((s, i) => (
            <span key={s.id} className={cn("h-2 rounded-full transition-all", i === p.step ? "w-5 bg-primary" : i < p.step ? "w-2 bg-primary/50" : "w-2 bg-foreground/15")} />
          ))}
        </div>
        <a {...issuerLink} data-mail-open-issuer onClick={(e) => p.onOpenWorks(e, p.win)} className="-my-2 -mr-2 flex h-[44px] items-center gap-1 px-2 text-[12.5px] font-medium text-muted-foreground hover:text-foreground">
          웍스 화면 열기
          <HugeiconsIcon icon={LinkSquare02Icon} size={14} aria-hidden />
        </a>
      </div>

      {p.step > 0 && (
        <ul data-mail-steps-done aria-label="끝낸 단계" className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
          {STEPS.slice(0, p.step).map((s) => (
            <li key={s.id} className="flex items-center gap-1">
              <HugeiconsIcon icon={Tick02Icon} size={12} className="text-primary" aria-hidden />
              {SHORT[s.id]}
            </li>
          ))}
        </ul>
      )}

      {p.videoPip === "closed" && !p.inPip && (
        <button type="button" data-mail-video-pip-open onClick={p.onVideoPip} className="mt-2 flex h-[44px] w-full items-center justify-center">
          <span className="glass flex h-9 items-center rounded-full px-4 text-[13px] font-semibold text-primary">웍스 화면 위에 작은 안내 띄우기</span>
        </button>
      )}
      {p.videoPip === "open" && !p.inPip && (
        <p data-mail-video-pip-on className="mt-2 text-center text-[12px] text-muted-foreground">작은 안내 창에 이 단계가 떠 있습니다</p>
      )}

      {p.issuerBlocked && (
        <a {...issuerLink} data-mail-issuer-blocked className={cn(buttonVariants(), "mt-3 h-[44px] w-full justify-between rounded-xl text-[14px]")} onClick={(e) => p.onOpenWorks(e, p.win)}>
          웍스 열기
          <HugeiconsIcon icon={LinkSquare02Icon} size={16} aria-hidden />
        </a>
      )}

      <h3 data-mail-step-title className="mt-3 text-[16px] leading-snug font-bold">
        <span className="mr-1.5 text-primary">{p.step + 1}</span>
        {cur.title}
      </h3>
      <StepPicture id={cur.id} />

      {cur.id === "name" && (
        <button type="button" data-mail-copy-name onClick={() => p.onCopyName(p.win)} className="mt-1 flex h-[44px] items-center">
          <span className={cn("glass flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold", p.copied && "text-primary")}>
            <HugeiconsIcon icon={p.copied ? Tick02Icon : Copy01Icon} size={14} aria-hidden />
            {p.copied ? `「${MAIL_APP_NAME}」 복사됨` : `「${MAIL_APP_NAME}」 복사`}
          </span>
        </button>
      )}

      {last ? (
        <form
          className="mt-3 flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            p.onConnect()
          }}
        >
          <div className="flex flex-col gap-1">
            {p.addressLocked ? (
              <div data-mail-address-saved className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl bg-foreground/[0.04] pl-3">
                <span className="min-w-0">
                  <span className="block text-[11.5px] text-muted-foreground">메일 주소</span>
                  <span className="block truncate text-[14px]">{p.address}</span>
                </span>
                <button type="button" onClick={p.onUnlockAddress} className="flex h-[44px] shrink-0 items-center px-3 text-[13px] font-semibold text-primary">
                  바꾸기
                </button>
              </div>
            ) : (
              <>
                <Label htmlFor="mail-address" className="text-[12px] text-muted-foreground">메일 주소</Label>
                <Input id="mail-address" type="email" autoComplete="email" placeholder="이름@haddscience.com" value={p.address} onChange={(e) => p.onAddress(e.target.value)} className="h-[44px] rounded-xl text-[14px]" />
              </>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="mail-app-password" className="text-[12px] text-muted-foreground">외부 앱 비밀번호</Label>
            <div className="relative">
              <PasswordInput
                id="mail-app-password"
                label="외부 앱 비밀번호"
                autoComplete="off"
                value={p.password}
                onChange={(e) => p.onPassword(e.target.value)}
                // 붙여 넣으면 바로 시험 접속
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text").trim()
                  if (pasted) {
                    e.preventDefault()
                    p.onPassword(pasted)
                    p.onConnect(pasted)
                  }
                }}
                aria-invalid={p.error ? true : undefined}
                aria-describedby={p.error ? "mail-connect-error" : undefined}
                className="h-[44px] rounded-xl pr-[146px] text-[14px]"
              />
              <button
                type="button"
                data-mail-paste
                disabled={p.busy}
                onPointerDown={(e) => e.preventDefault()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => p.onPaste(p.win)}
                // 오른쪽 끝은 「비밀번호 보기」 눈 토글(44px) 자리
                className="absolute top-1/2 right-[46px] flex h-[44px] -translate-y-1/2 items-center px-1 disabled:opacity-50"
              >
                <span className="glass flex h-8 items-center rounded-full px-3.5 text-[13px] font-semibold text-primary">붙여넣기</span>
              </button>
            </div>
          </div>
          {p.error && (
            <p id="mail-connect-error" role="alert" className="text-[13px] text-destructive">
              {p.error}
            </p>
          )}
          <div className="flex gap-2">
            <BackButton onClick={() => p.onStep(p.step - 1)} />
            <Button type="submit" disabled={p.busy || !p.password.trim() || !p.address.trim()} className="h-[44px] flex-1 rounded-xl text-[14px]">
              {p.busy ? <Spinner /> : "연결"}
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex gap-2">
          {p.step > 0 && <BackButton onClick={() => p.onStep(p.step - 1)} />}
          <Button type="button" data-mail-step-done className="h-[44px] flex-1 rounded-xl text-[14px]" onClick={() => p.onStep(p.step + 1)}>
            했어요
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * 처음 메일 탭 — 「웍스 메일 연결」 하나로 시작해 한 번에 한 단계씩 안내한다.
 * Chrome · Edge 데스크톱은 웍스 팝업 위에 항상 떠 있는 작은 안내 창(Document Picture-in-Picture)에서 끝내고,
 * 그 밖(Safari · Firefox · 폰)은 이 창 안의 같은 단계 카드로 한다.
 */
/**
 * 주소 칸: defaultAddress 는 서버가 고른 값(lib/mail/address.ts) — 저장한 주소 · 계정 이메일 · 빈칸.
 * addressSaved 면 전에 연결한 주소라 묻지 않고 한 줄로 보여 준다.
 */
export function MailConnect({ defaultAddress, addressSaved = false, onConnected }: { defaultAddress: string; addressSaved?: boolean; onConnected: (address: string) => void }) {
  const [step, setStep] = useState<number | null>(null)
  const [address, setAddress] = useState(defaultAddress)
  const [editAddress, setEditAddress] = useState(false)
  const savedAtMount = useRef(addressSaved)
  const [password, setPassword] = useState("")
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issuerBlocked, setIssuerBlocked] = useState(false)
  const [pip, setPip] = useState<{ win: Window; root: HTMLElement } | null>(null)
  const busyRef = useRef(false)
  const issuer = useRef<Window | null>(null)
  // 폰 동영상 PiP 안내(Document PiP 가 없는 기기) — 미리 준비해 두고 클릭 안에서 띄운다
  const videoPip = useRef<VideoPip | null>(null)
  const [videoPipState, setVideoPipState] = useState<"off" | "closed" | "open">("off")
  const tried = useRef<string | null>(null)
  const stepRef = useRef<number | null>(null)
  useEffect(() => {
    stepRef.current = step
  }, [step])

  // 새 탭에서 돌아와 페이지가 다시 읽혔으면 하던 단계에서 잇는다
  useEffect(() => {
    const s = parseSaved(sessionStorage.getItem(STATE_KEY))
    if (!s) return
    setStep(s.step)
    setCopied(s.copied)
    // 저장한 주소가 있으면 그게 앞선다
    if (s.address && !savedAtMount.current) setAddress(s.address)
  }, [])

  useEffect(() => {
    if (step === null) return
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify({ step, address, copied }))
    } catch {}
  }, [step, address, copied])

  // 이 화면을 떠나면 안내 창도 닫는다
  useEffect(() => () => pipApi()?.window?.close(), [])

  useEffect(() => {
    if (canUsePip(window)) return
    const vp = prepareVideoPip(stepRef.current ?? 0, (open) => setVideoPipState(open ? "open" : "closed"))
    if (!vp) return
    videoPip.current = vp
    setVideoPipState("closed")
    return () => {
      vp.destroy()
      videoPip.current = null
    }
  }, [])

  // 단계가 바뀌면 작은 창 안의 그림도 바꾼다
  useEffect(() => {
    if (step !== null) videoPip.current?.draw(step)
  }, [step])

  function openVideoPipHere() {
    openVideoPip(stepRef.current ?? 0)
  }

  /** 클릭 핸들러 안에서 동기로 — await 뒤에는 브라우저가 막는다 */
  function openVideoPip(at?: number) {
    const vp = videoPip.current
    if (!vp || vp.isOpen()) return
    if (at !== undefined) vp.draw(at)
    vp.open()
  }

  const connect = useCallback(
    async (pw?: string) => {
      const value = (pw ?? password).trim()
      if (!value || !address.trim() || busyRef.current) return
      busyRef.current = true
      tried.current = value
      setBusy(true)
      setError(null)
      try {
        const res = await fetch(apiUrl("/api/mail/connect"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address: address.trim(), password: value }),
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
        pipApi()?.window?.close()
        videoPip.current?.close()
        try {
          issuer.current?.close()
        } catch {}
        onConnected(address.trim())
      } finally {
        busyRef.current = false
        setBusy(false)
      }
    },
    [address, password, onConnected],
  )

  // 옴니스 창 · 안내 창으로 돌아오면 — 읽기 권한이 이미 있을 때만 클립보드를 본다(묻는 창을 띄우지 않는다).
  // 비밀번호 꼴의 값이면 마지막 단계로 건너뛰어 바로 연결 시험
  useEffect(() => {
    if (step === null || step === LAST_STEP) return
    const wins = [window, ...(pip ? [pip.win] : [])]
    const check = async (w: Window) => {
      if (w.document.visibilityState !== "visible" || stepRef.current === null || stepRef.current === LAST_STEP) return
      try {
        const perm = await w.navigator.permissions.query({ name: "clipboard-read" as PermissionName })
        if (perm.state !== "granted") return
        const t = (await w.navigator.clipboard.readText()).trim()
        if (!looksLikeAppPassword(t) || t === tried.current) return
        setStep(LAST_STEP)
        setPassword(t)
        void connect(t)
      } catch {}
    }
    const offs = wins.map((w) => {
      const on = () => void check(w)
      w.addEventListener("focus", on)
      w.document.addEventListener("visibilitychange", on)
      return () => {
        w.removeEventListener("focus", on)
        w.document.removeEventListener("visibilitychange", on)
      }
    })
    return () => offs.forEach((off) => off())
  }, [step, pip, connect])

  /**
   * 웍스 화면 링크를 눌렀을 때 — 클릭 핸들러 안에서 동기로만 연다(await 뒤에 열면 폰 · 사파리가 막는다).
   * 폰 · 좁은 화면은 막지 않고 링크 그대로 새 탭 · 외부 브라우저로. PC 는 팝업으로 바꿔 열고, 팝업이 막히면 링크 그대로 새 탭.
   */
  function openIssuer(e: MouseEvent<HTMLAnchorElement>, from: Window) {
    // 폰: 웍스로 넘어가기 전에(같은 클릭 안에서) 작은 안내 창을 먼저 띄운다
    if (from === window) openVideoPip(stepRef.current ?? 0)
    const target = issuerTarget(window.matchMedia("(min-width: 768px)").matches, window.screen)
    if (target.kind === "tab") {
      setIssuerBlocked(false)
      return
    }
    let popup = openWorksPopup(window, target.features)
    // 안내 창의 클릭이면 그 창에서 다시 시도
    if (!popup && from !== window) popup = openWorksPopup(from, target.features)
    if (popup) {
      e.preventDefault()
      issuer.current = popup
    }
    setIssuerBlocked(!popup)
  }

  async function openPip() {
    const api = pipApi()
    if (!api) return
    try {
      const win = await api.requestWindow({ ...PIP_SIZE })
      copyStyles(win)
      const root = win.document.createElement("div")
      root.className = "p-2"
      win.document.body.appendChild(root)
      win.addEventListener("pagehide", () => setPip(null), { once: true })
      setPip({ win, root })
    } catch {
      // 거절 · 미지원 — 이 창 안의 단계 카드로 한다
    }
  }

  /** 한 번의 클릭으로 안내 창과 웍스 팝업을 함께 연다. 팝업이 막히면 안내 창의 「웍스 열기」 로 */
  function start(e: MouseEvent<HTMLAnchorElement>) {
    setStep(0)
    setError(null)
    // requestWindow 는 사용자 동작이 살아 있을 때 먼저 부른다(동기 구간에서 호출된다)
    if (canUsePip(window)) void openPip()
    openIssuer(e, window)
  }

  async function copyName(win: Window) {
    try {
      await win.navigator.clipboard.writeText(MAIL_APP_NAME)
      setCopied(true)
    } catch {}
  }

  /** 붙여넣기 단추 — 권한이 거절되면 칸을 그대로 둔다 */
  async function paste(win: Window) {
    let text = ""
    try {
      text = (await win.navigator.clipboard.readText()).trim()
    } catch {
      return
    }
    if (!text) return
    setPassword(text)
    void connect(text)
  }

  const guide = (win: Window, inPip: boolean) =>
    step === null ? null : (
      <GuideCard
        win={win}
        inPip={inPip}
        step={step}
        copied={copied}
        issuerBlocked={issuerBlocked}
        address={address}
        addressLocked={addressSaved && !editAddress && !!address.trim()}
        onUnlockAddress={() => setEditAddress(true)}
        password={password}
        busy={busy}
        error={error}
        onStep={(n) => setStep(Math.max(0, Math.min(LAST_STEP, n)))}
        onCopyName={(w) => void copyName(w)}
        onOpenWorks={openIssuer}
        onAddress={setAddress}
        onPassword={setPassword}
        onConnect={(pw) => void connect(pw)}
        onPaste={(w) => void paste(w)}
        videoPip={videoPipState}
        onVideoPip={openVideoPipHere}
      />
    )

  return (
    <div data-mail-connect data-pip={pip ? "" : undefined} className="flex min-h-0 flex-1 overflow-y-auto p-4">
      <div className="m-auto w-full max-w-[400px]">
        {step === null ? (
          <div className="glass flex flex-col items-center rounded-3xl px-5 py-7 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
              <HugeiconsIcon icon={Mail01Icon} size={24} aria-hidden />
            </span>
            <h2 className="mt-3 text-[18px] font-bold">메일 탭</h2>
            <p className="mt-1 text-[13px] text-muted-foreground">웍스 메일을 여기서 읽고 답합니다</p>
            <a {...issuerLink} data-mail-start onClick={start} className={cn(buttonVariants(), "mt-5 h-[44px] w-full rounded-xl text-[14px]")}>
              웍스 메일 연결
            </a>
          </div>
        ) : pip ? (
          <div data-mail-pip-note className="glass flex flex-col items-center rounded-3xl px-5 py-6 text-center">
            <p className="text-[14px] font-semibold">작은 안내 창에서 이어서 하세요</p>
            <p className="mt-1 text-[12.5px] text-muted-foreground">
              {step + 1} / {STEPS.length} · {STEPS[step].title}
            </p>
            <Button type="button" variant="outline" className="mt-4 h-[44px] w-full rounded-xl text-[14px]" onClick={() => pip.win.close()}>
              이 창에서 하기
            </Button>
          </div>
        ) : (
          guide(window, false)
        )}
      </div>
      {pip && createPortal(guide(pip.win, true), pip.root)}
    </div>
  )
}
