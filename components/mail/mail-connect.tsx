"use client"

import { useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Mail01Icon, LinkSquare02Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"

/** 웍스의 외부 앱 비밀번호 발급 화면 — 웍스는 X-Frame-Options SAMEORIGIN 이라 iframe 으로 열 수 없다 */
export const WORKS_APP_PASSWORD_URL = "https://common.worksmobile.com/security-settings/app-password"

/** PC 는 옆에 띄우는 작은 창, 폰은 새 탭 */
function openIssuer() {
  const wide = window.matchMedia("(min-width: 768px)").matches
  if (!wide) {
    window.open(WORKS_APP_PASSWORD_URL, "_blank", "noopener")
    return
  }
  const w = 760
  const h = 820
  const left = Math.max(0, window.screenX + window.outerWidth - w - 40)
  const top = Math.max(0, window.screenY + 60)
  window.open(WORKS_APP_PASSWORD_URL, "works-app-password", `popup=yes,width=${w},height=${h},left=${left},top=${top},noopener`)
}

/** 처음 메일 탭 — 발급 화면 열기 · 주소 · 붙여 넣기 · 연결. 붙여 넣으면 바로 시험 접속한다 */
export function MailConnect({ defaultAddress, onConnected }: { defaultAddress: string; onConnected: () => void }) {
  const [address, setAddress] = useState(defaultAddress)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function connect(pw = password) {
    if (!pw.trim() || !address.trim() || busy) return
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
      onConnected()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-mail-connect className="flex min-h-0 flex-1 items-center justify-center p-4">
      <div className="glass w-full max-w-[400px] rounded-3xl p-6">
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-full bg-primary/10 text-primary">
            <HugeiconsIcon icon={Mail01Icon} size={22} aria-hidden />
          </span>
          <h2 className="text-[18px] font-bold">웍스 메일 연결</h2>
        </div>

        <Button type="button" variant="outline" className="mt-5 h-11 w-full justify-between rounded-xl text-[14px]" onClick={openIssuer}>
          외부 앱 비밀번호 발급
          <HugeiconsIcon icon={LinkSquare02Icon} size={16} aria-hidden />
        </Button>

        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void connect()
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mail-address" className="text-[12.5px] text-muted-foreground">메일 주소</Label>
            <Input id="mail-address" type="email" autoComplete="email" value={address} onChange={(e) => setAddress(e.target.value)} className="h-11 rounded-xl text-[14px]" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mail-app-password" className="text-[12.5px] text-muted-foreground">외부 앱 비밀번호</Label>
            <Input
              id="mail-app-password"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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
              className="h-11 rounded-xl text-[14px]"
            />
          </div>
          {error && (
            <p id="mail-connect-error" role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || !password.trim() || !address.trim()} className="mt-1 h-11 rounded-xl text-[14px]">
            {busy ? <Spinner /> : "연결"}
          </Button>
        </form>
      </div>
    </div>
  )
}
