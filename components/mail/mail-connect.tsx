"use client"

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react"
import { createPortal } from "react-dom"
import { HugeiconsIcon } from "@hugeicons/react"
import { Mail01Icon, LinkSquare02Icon, Copy01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/ui/password-input"
import { prepareVideoPip, readVideoPipEnv, type VideoPip } from "./step-video-pip"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { cn } from "@/lib/utils"
import {
  MAIL_APP_NAME,
  PIP_SIZE,
  STATE_KEY,
  WORKS_APP_PASSWORD_URL,
  WORKS_STEPS,
  canUsePip,
  issuerTarget,
  looksLikeAppPassword,
  parseSaved,
  opensInSafari,
  safariUrl,
  WORKS_GUIDE_PATH,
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

/** 클립보드를 스크립트로 읽을 수 있는가 — http(보안 컨텍스트가 아님)에서는 navigator.clipboard 가 없다 */
/** Safari 스킴으로 연 뒤 이 화면이 숨겨지기를 기다리는 시간 — 넘으면 안 열린 것으로 본다 */
const SAFARI_WAIT_MS = 1500
const canReadClipboard = (win: Window) => win.isSecureContext && typeof win.navigator.clipboard?.readText === "function"

interface GuideProps {
  win: Window
  /** 웍스에 다녀왔다 — 할 일 목록은 접고 붙여넣기부터 */
  returned: boolean
  onShowSteps: () => void
  copied: boolean
  issuerBlocked: boolean
  /** 폰에서 작은 안내 창을 못 띄우면 — 할 일을 먼저 보여 주고 이 단추로 웍스에 간다 */
  goWorks?: boolean
  address: string
  /** 전에 연결에 성공한 주소 — 칸 대신 한 줄로 보여 주고 「바꾸기」 로만 고친다 */
  addressLocked: boolean
  onUnlockAddress: () => void
  password: string
  busy: boolean
  error: string | null
  inPip?: boolean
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

/**
 * 안내 카드 하나 — 웍스에서 할 일(로그인~복사)을 한눈에, 그 아래 붙여 넣고 연결.
 * 「했어요」 로 단계를 넘기지 않는다: 웍스에서 복사까지 끝내고 한 번만 돌아오면 된다.
 */
function GuideCard(p: GuideProps) {
  const pasteButton = canReadClipboard(p.win)
  return (
    <div data-mail-guide data-returned={p.returned ? "" : undefined} className={cn("glass w-full rounded-3xl", p.inPip ? "p-4" : "p-5")}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-bold">웍스에서 할 일</h3>
        <a {...issuerLink} data-mail-open-issuer onClick={(e) => p.onOpenWorks(e, p.win)} className="-my-2 -mr-2 flex h-[44px] items-center gap-1 px-2 text-[12.5px] font-medium text-muted-foreground hover:text-foreground">
          웍스 화면 열기
          <HugeiconsIcon icon={LinkSquare02Icon} size={14} aria-hidden />
        </a>
      </div>

      {p.returned ? (
        <button type="button" data-mail-show-steps onClick={p.onShowSteps} className="mt-1 flex min-h-[44px] w-full items-center justify-between gap-2 text-left text-[13px] text-muted-foreground">
          <span>웍스에서 복사까지 했으면 아래에 붙여 넣으세요</span>
          <span className="shrink-0 font-semibold text-primary">할 일 보기</span>
        </button>
      ) : (
        <ol data-mail-works-steps aria-label="웍스에서 할 일" className="mt-2 flex flex-col gap-1.5">
          {WORKS_STEPS.map((s, i) => (
            <li key={s.id} data-step={s.id} className="flex flex-col gap-1">
              <span className="flex items-baseline gap-2 text-[14px] leading-snug">
                <span className="w-4 shrink-0 font-bold text-primary">{i + 1}</span>
                <span className={cn(s.id !== "name" && "font-medium")}>{s.id === "name" ? "앱 이름에" : s.title}</span>
              </span>
              {s.id === "login" && <span className="ml-6 text-[12px] text-muted-foreground">이미 로그인돼 있으면 건너뜁니다</span>}
              {s.id === "name" && (
                // 웍스에 직접 쳐야 해서 크게 보여 준다
                <span className="ml-6 flex items-center gap-2">
                  <span data-mail-app-name className="rounded-xl border-2 border-primary bg-background px-4 py-1 text-[22px] leading-tight font-bold tracking-wide">
                    {MAIL_APP_NAME}
                  </span>
                  <button type="button" data-mail-copy-name onClick={() => p.onCopyName(p.win)} className="flex h-[44px] items-center">
                    <span className={cn("glass flex h-8 items-center gap-1 rounded-full px-3 text-[12.5px] font-semibold", p.copied && "text-primary")}>
                      <HugeiconsIcon icon={p.copied ? Tick02Icon : Copy01Icon} size={14} aria-hidden />
                      {p.copied ? "복사됨" : "복사"}
                    </span>
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}

      {p.videoPip === "closed" && !p.inPip && !p.returned && (
        <button type="button" data-mail-video-pip-open onClick={p.onVideoPip} className="mt-1 flex h-[44px] w-full items-center justify-center">
          <span className="glass flex h-9 items-center rounded-full px-4 text-[13px] font-semibold text-primary">웍스 화면 위에 작은 안내 띄우기</span>
        </button>
      )}
      {p.videoPip === "open" && !p.inPip && (
        <p data-mail-video-pip-on className="mt-1 text-center text-[12px] text-muted-foreground">작은 안내 창에서 단계가 저절로 넘어갑니다</p>
      )}

      {p.goWorks && !p.issuerBlocked && !p.returned && !p.inPip && (
        <>
          <p data-mail-go-works-note className="mt-3 text-[12.5px] text-muted-foreground">이 할 일을 기억해 두고 웍스로 가세요. 복사하고 돌아오면 바로 붙여 넣을 수 있습니다</p>
          <a {...issuerLink} data-mail-go-works className={cn(buttonVariants(), "mt-2 h-[44px] w-full justify-between rounded-xl text-[14px]")} onClick={(e) => p.onOpenWorks(e, p.win)}>
            웍스로 가기
            <HugeiconsIcon icon={LinkSquare02Icon} size={16} aria-hidden />
          </a>
        </>
      )}
      {p.issuerBlocked && (
        <a {...issuerLink} data-mail-issuer-blocked className={cn(buttonVariants(), "mt-3 h-[44px] w-full justify-between rounded-xl text-[14px]")} onClick={(e) => p.onOpenWorks(e, p.win)}>
          웍스 열기
          <HugeiconsIcon icon={LinkSquare02Icon} size={16} aria-hidden />
        </a>
      )}

      <form
        data-mail-paste-form
        className="mt-4 flex flex-col gap-2.5 border-t border-foreground/10 pt-4"
        onSubmit={(e) => {
          e.preventDefault()
          p.onConnect()
        }}
      >
        <h3 data-mail-step-title className="text-[15px] leading-snug font-bold">
          <span className="mr-1.5 text-primary">{WORKS_STEPS.length + 1}</span>
          돌아와서 붙여 넣고 연결
        </h3>
        <div className="flex flex-col gap-1">
          {p.addressLocked ? (
            <div data-mail-address-saved className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl bg-foreground/[0.04] pl-3">
              <span className="min-w-0">
                <span className="block text-[11.5px] text-muted-foreground">웍스 메일 주소</span>
                <span className="block truncate text-[14px]">{p.address}</span>
              </span>
              <button type="button" onClick={p.onUnlockAddress} className="flex h-[44px] shrink-0 items-center px-3 text-[13px] font-semibold text-primary">
                바꾸기
              </button>
            </div>
          ) : (
            <>
              <Label htmlFor="mail-address" className="text-[12px] text-muted-foreground">웍스 메일 주소</Label>
              {/* 예시 주소는 두지 않는다 — 「이름」 에 한글 이름을 넣거나 예시를 그대로 쓰는 일이 있었다 */}
              <Input id="mail-address" type="email" autoComplete="email" inputMode="email" value={p.address} onChange={(e) => p.onAddress(e.target.value)} className="h-[44px] rounded-xl text-[14px]" />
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
              placeholder={pasteButton ? undefined : "눌러서 붙여넣기"}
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
              className={cn("h-[44px] rounded-xl text-[14px]", pasteButton && "pr-[146px]")}
            />
            {pasteButton && (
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
            )}
          </div>
        </div>
        {p.error && (
          <p id="mail-connect-error" role="alert" className="text-[13px] text-destructive">
            {p.error}
          </p>
        )}
        <Button type="submit" disabled={p.busy || !p.password.trim() || !p.address.trim()} className="h-[44px] w-full rounded-xl text-[14px]">
          {p.busy ? <Spinner /> : "연결"}
        </Button>
      </form>
    </div>
  )
}

/**
 * 처음 메일 탭 — 「웍스 메일 연결」 하나로 시작한다. 웍스에서 할 일(1~4)을 한눈에 보여 주고 웍스를 연다.
 * 사용자는 웍스에서 복사까지 끝내고 한 번만 돌아온다 — 돌아오면 붙여넣기 칸부터(클립보드를 읽을 수 있으면 채워서 바로 연결).
 * Chrome · Edge 데스크톱은 웍스 팝업 위에 항상 떠 있는 작은 안내 창(Document Picture-in-Picture)에 같은 카드를,
 * 폰은 웍스 탭 위에 1~4단계를 저절로 넘기는 작은 영상(동영상 PiP)을 띄운다. 그 밖은 이 창 안의 카드.
 *
 * 주소 칸: defaultAddress 는 서버가 고른 값(lib/mail/address.ts) — 저장한 주소 · 계정 이메일 · 빈칸.
 * addressSaved 면 전에 연결한 주소라 묻지 않고 한 줄로 보여 준다.
 */
export function MailConnect({ defaultAddress, addressSaved = false, onConnected }: { defaultAddress: string; addressSaved?: boolean; onConnected: (address: string) => void }) {
  const [started, setStarted] = useState(false)
  const [returned, setReturned] = useState(false)
  const [address, setAddress] = useState(defaultAddress)
  const [editAddress, setEditAddress] = useState(false)
  const savedAtMount = useRef(addressSaved)
  const [password, setPassword] = useState("")
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issuerBlocked, setIssuerBlocked] = useState(false)
  const [goWorks, setGoWorks] = useState(false)
  // iOS 홈 화면 앱에서 Safari 스킴이 안 열렸으면 그 뒤로는 원래 링크로
  const safariFailed = useRef(false)
  const [pip, setPip] = useState<{ win: Window; root: HTMLElement } | null>(null)
  const busyRef = useRef(false)
  const issuer = useRef<Window | null>(null)
  // 웍스로 넘어갔는가 — 돌아왔을 때(포커스 · 화면 보임) 붙여넣기부터 보여 주는 기준
  const left = useRef(false)
  // 폰 동영상 PiP 안내(Document PiP 가 없는 기기) — 미리 준비해 두고 클릭 안에서 띄운다
  const videoPip = useRef<VideoPip | null>(null)
  const [videoPipState, setVideoPipState] = useState<"off" | "closed" | "open">("off")
  const tried = useRef<string | null>(null)

  // 새 탭에서 돌아와 페이지가 다시 읽혔으면(로그인을 거쳤어도) 안내를 잇는다 — 웍스에 다녀왔으면 붙여넣기부터
  useEffect(() => {
    const s = parseSaved(sessionStorage.getItem(STATE_KEY))
    if (!s) return
    setStarted(true)
    setReturned(s.left)
    left.current = s.left
    // 저장한 주소가 있으면 그게 앞선다
    if (s.address && !savedAtMount.current) setAddress(s.address)
  }, [])

  useEffect(() => {
    if (!started) return
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify({ address, left: returned || left.current }))
    } catch {}
  }, [started, returned, address])

  // 이 화면을 떠나면 안내 창도 닫는다
  useEffect(() => () => pipApi()?.window?.close(), [])

  useEffect(() => {
    if (canUsePip(window)) return
    const vp = prepareVideoPip((open) => setVideoPipState(open ? "open" : "closed"))
    if (!vp) return
    videoPip.current = vp
    setVideoPipState("closed")
    return () => {
      vp.destroy()
      videoPip.current = null
    }
  }, [])

  /** 클릭 핸들러 안에서 동기로 — await 뒤에는 브라우저가 막는다 */
  function openVideoPip() {
    const vp = videoPip.current
    if (!vp || vp.isOpen()) return
    vp.open()
  }

  /** 웍스로 넘어갔다 — 이어하기에도 남긴다(돌아올 때 페이지가 다시 읽혀도 붙여넣기부터) */
  const markLeft = useCallback(() => {
    left.current = true
    try {
      const s = parseSaved(sessionStorage.getItem(STATE_KEY))
      if (s) sessionStorage.setItem(STATE_KEY, JSON.stringify({ ...s, left: true }))
    } catch {}
  }, [])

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

  // 옴니스 창 · 안내 창으로 돌아오면 — 붙여넣기 칸부터. 클립보드는 읽기 권한이 이미 있을 때만 본다(묻는 창을 띄우지 않는다):
  // 비밀번호 꼴의 값이면 채워서 바로 연결 시험, 아니면 비밀번호 칸에 포커스만
  useEffect(() => {
    if (!started) return
    const wins = [window, ...(pip ? [pip.win] : [])]
    const back = async (w: Window) => {
      if (w.document.visibilityState === "hidden") {
        markLeft()
        return
      }
      if (!left.current || busyRef.current) return
      setReturned(true)
      try {
        if (canReadClipboard(w)) {
          const perm = await w.navigator.permissions.query({ name: "clipboard-read" as PermissionName })
          if (perm.state === "granted") {
            const t = (await w.navigator.clipboard.readText()).trim()
            if (looksLikeAppPassword(t) && t !== tried.current) {
              setPassword(t)
              void connect(t)
              return
            }
          }
        }
      } catch {}
      const input = w.document.getElementById("mail-app-password") as HTMLInputElement | null
      if (input && !input.value && w.document.activeElement !== input) {
        input.scrollIntoView({ block: "center" })
        input.focus({ preventScroll: true })
      }
    }
    const offs = wins.map((w) => {
      const on = () => void back(w)
      w.addEventListener("focus", on)
      w.document.addEventListener("visibilitychange", on)
      return () => {
        w.removeEventListener("focus", on)
        w.document.removeEventListener("visibilitychange", on)
      }
    })
    return () => offs.forEach((off) => off())
  }, [started, pip, connect, markLeft])

  /**
   * 웍스 화면 링크를 눌렀을 때 — 클릭 핸들러 안에서 동기로만 연다(await 뒤에 열면 폰 · 사파리가 막는다).
   * 폰 · 좁은 화면은 막지 않고 링크 그대로 새 탭 · 외부 브라우저로. PC 는 팝업으로 바꿔 열고, 팝업이 막히면 링크 그대로 새 탭.
   */
  function openIssuer(e: MouseEvent<HTMLAnchorElement>, from: Window) {
    markLeft()
    // 폰: 웍스로 넘어가기 전에(같은 클릭 안에서) 작은 안내 영상을 먼저 띄운다
    if (from === window) openVideoPip()
    const target = issuerTarget(window.matchMedia("(min-width: 768px)").matches, window.screen)
    if (target.kind === "tab") {
      setIssuerBlocked(false)
      if (from === window && opensInSafari(readVideoPipEnv())) {
        // iOS 홈 화면 앱 — 링크는 앱 안 시트로 떠서 앱 전환으로 오갈 수 없고 PiP 도 못 띄운다. 먼저 Safari 앱으로 안내 페이지를 열어 본다
        if (!safariFailed.current) {
          e.preventDefault()
          let away = false
          const gone = () => {
            if (document.visibilityState === "hidden") away = true
          }
          // blur 는 보지 않는다 — 스킴을 열지 못해도 blur 가 오는 브라우저가 있다(CI Chromium). 앱이 바뀌면 화면이 숨겨진다
          document.addEventListener("visibilitychange", gone)
          window.addEventListener("pagehide", gone)
          // 웍스 대신 Safari 의 안내 페이지 — 거기서 PiP 를 띄우고 웍스를 연다. https 가 아니면(로컬 · 시험) 스킴을 못 만드니 원래 링크로
          const guideUrl = safariUrl(`${window.location.origin}${apiUrl(WORKS_GUIDE_PATH)}`)
          if (!guideUrl.startsWith("x-safari-")) {
            safariFailed.current = true
            setIssuerBlocked(true)
            return
          }
          window.location.href = guideUrl
          window.setTimeout(() => {
            document.removeEventListener("visibilitychange", gone)
            window.removeEventListener("pagehide", gone)
            if (away || document.visibilityState === "hidden") return
            // Safari 가 열리지 않았다 — 원래 링크(앱 안 시트)로
            safariFailed.current = true
            setIssuerBlocked(true)
          }, SAFARI_WAIT_MS)
          return
        }
        // 앱 안 시트 — 시트가 이 화면을 덮을 뿐 화면이 숨겨지지 않아 돌아옴을 못 알아챈다. 「완료」 로 닫으면 붙여넣기부터
        window.setTimeout(() => setReturned(true), 600)
      }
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
      // 거절 · 미지원 — 이 창 안의 카드로 한다
    }
  }

  /** 한 번의 클릭으로 안내 창과 웍스 팝업을 함께 연다. 팝업이 막히면 안내 창의 「웍스 열기」 로 */
  function start(e: MouseEvent<HTMLAnchorElement>) {
    setStarted(true)
    setReturned(false)
    setError(null)
    try {
      sessionStorage.setItem(STATE_KEY, JSON.stringify({ address, left: false }))
    } catch {}
    // 폰인데 작은 안내 창을 못 띄우면(iOS 홈 화면 앱 등) 바로 웍스로 보내지 않는다 — 할 일을 먼저 보여 주고 「웍스로 가기」
    const phone = issuerTarget(window.matchMedia("(min-width: 768px)").matches, window.screen).kind === "tab"
    if (phone && !videoPip.current) {
      e.preventDefault()
      setGoWorks(true)
      return
    }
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
    !started ? null : (
      <GuideCard
        win={win}
        inPip={inPip}
        returned={returned}
        onShowSteps={() => setReturned(false)}
        copied={copied}
        issuerBlocked={issuerBlocked}
        goWorks={goWorks}
        address={address}
        addressLocked={addressSaved && !editAddress && !!address.trim()}
        onUnlockAddress={() => setEditAddress(true)}
        password={password}
        busy={busy}
        error={error}
        onCopyName={(w) => void copyName(w)}
        onOpenWorks={openIssuer}
        onAddress={setAddress}
        onPassword={setPassword}
        onConnect={(pw) => void connect(pw)}
        onPaste={(w) => void paste(w)}
        videoPip={videoPipState}
        onVideoPip={openVideoPip}
      />
    )

  return (
    <div data-mail-connect data-pip={pip ? "" : undefined} className="flex min-h-0 flex-1 overflow-y-auto p-4">
      <div className="m-auto w-full max-w-[400px]">
        {!started ? (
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
            <p className="mt-1 text-[12.5px] text-muted-foreground">웍스에서 복사까지 하고 안내 창에 붙여 넣으면 끝납니다</p>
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
