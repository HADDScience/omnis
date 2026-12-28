"use client"

import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Copy01Icon,
  Delete02Icon,
  LaptopIcon,
  SmartPhone01Icon,
  Tablet01Icon,
} from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { apiUrl } from "@/lib/base-path"
import { DEVICE_KIND_LABEL, isDeviceKind } from "@/lib/push-device"
import { currentSubscription } from "@/lib/pwa"

interface Device {
  id: string
  key: string
  name: string
  kind: string | null
  enabled: boolean
  position: number | null
  active: boolean
  createdAt: string
  lastReceivedAt: string | null
  lastSuccessAt: string | null
  lastFailureAt: string | null
  lastFailureReason: string | null
}

const KIND_ICON = { phone: SmartPhone01Icon, tablet: Tablet01Icon, desktop: LaptopIcon } as const

const FAILURE_LABEL: Record<string, string> = {
  "403": "푸시 서비스가 거절",
  timeout: "시간 초과",
}

function day(iso: string) {
  return new Date(iso).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric" })
}

function when(iso: string) {
  const d = new Date(iso)
  const mins = Math.round((Date.now() - d.getTime()) / 60_000)
  if (mins < 1) return "방금"
  if (mins < 60) return `${mins}분 전`
  if (mins < 24 * 60) return `${Math.round(mins / 60)}시간 전`
  return d.toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })
}

async function sha16(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16)
}

/**
 * 알림 받는 기기 — 쓰는 기기가 없을 때 알림이 가는 순서(위에서부터 하나만). 규칙: lib/push-routing.ts.
 * 순서 바꾸기 · 끄기 · 지우기 · 기기별 시험. endpoint 는 받지 않는다 — 「이 기기」 는 endpoint 해시로 맞춘다.
 */
export function PushDevices() {
  const [devices, setDevices] = useState<Device[] | null>(null)
  const [error, setError] = useState(false)
  const [mine, setMine] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(() => {
    setError(false)
    fetch(apiUrl("/api/push/devices"))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { devices: Device[] }) => setDevices(d.devices))
      .catch(() => setError(true))
  }, [])

  useEffect(() => {
    load()
    void currentSubscription()
      .then((s) => (s ? sha16(s.endpoint) : null))
      .then(setMine)
      .catch(() => setMine(null))
  }, [load])

  async function call(id: string, init: RequestInit & { url?: string }, failMsg: string) {
    setBusy(id)
    const res = await fetch(init.url ?? apiUrl("/api/push/devices"), init).catch(() => null)
    setBusy(null)
    if (!res?.ok) {
      const data = await res?.json().catch(() => ({}))
      toast.error(data?.error ?? failMsg)
      return false
    }
    return true
  }

  async function move(index: number, dir: -1 | 1) {
    if (!devices) return
    const on = devices.filter((d) => d.enabled)
    const next = [...on]
    const [d] = next.splice(index, 1)
    next.splice(index + dir, 0, d)
    const before = devices
    setDevices([...next, ...devices.filter((x) => !x.enabled)])
    const ok = await call(
      d.id,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ order: next.map((x) => x.id) }) },
      "순서를 바꾸지 못했습니다."
    )
    if (!ok) setDevices(before)
    else load()
  }

  async function setEnabled(d: Device, enabled: boolean) {
    const ok = await call(
      d.id,
      { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: d.id, enabled }) },
      "기기 설정을 바꾸지 못했습니다."
    )
    if (ok) load()
  }

  async function remove(d: Device) {
    const ok = await call(d.id, { method: "DELETE", url: apiUrl(`/api/push/devices?id=${d.id}`) }, "기기를 지우지 못했습니다.")
    if (ok) {
      toast.success(`${d.name} 을(를) 지웠습니다.`)
      load()
    }
  }

  async function test(d: Device) {
    const ok = await call(
      d.id,
      { method: "POST", url: apiUrl("/api/push/test"), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: d.id }) },
      "시험 알림을 보내지 못했습니다."
    )
    if (ok) toast.success(`${d.name} 로 보냈습니다.`)
  }

  async function copyLink() {
    await navigator.clipboard?.writeText(`${window.location.origin}${apiUrl("/settings")}`).catch(() => {})
    toast.success("주소를 복사했습니다.")
  }

  const on = devices?.filter((d) => d.enabled) ?? []
  const off = devices?.filter((d) => !d.enabled) ?? []
  const hasPhone = devices?.some((d) => d.kind === "phone") ?? false

  return (
    <Card data-push-devices>
      <CardHeader>
        <CardTitle className="text-base">알림 받는 기기</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
            <span>기기 목록을 불러오지 못했습니다.</span>
            <Button variant="outline" size="sm" className="touch-target" onClick={load}>
              다시 시도
            </Button>
          </div>
        ) : devices === null ? (
          <div className="flex flex-col gap-2" aria-busy="true">
            <Skeleton className="h-[76px] w-full rounded-xl" />
            <Skeleton className="h-[76px] w-full rounded-xl" />
          </div>
        ) : (
          <>
            {!hasPhone && (
              <div
                data-push-no-phone
                className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm backdrop-blur-sm sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="flex items-center gap-2">
                  <HugeiconsIcon icon={SmartPhone01Icon} size={16} aria-hidden />
                  휴대폰 없음
                </span>
                <Button variant="outline" className="touch-target h-10 shrink-0" onClick={copyLink}>
                  <HugeiconsIcon icon={Copy01Icon} size={15} aria-hidden />
                  휴대폰에서 열 주소 복사
                </Button>
              </div>
            )}
            {devices.length === 0 ? null : (
              <ol className="flex flex-col gap-2">
                {[...on, ...off].map((d) => {
                  const index = on.indexOf(d)
                  const kind = isDeviceKind(d.kind) ? d.kind : "desktop"
                  const failed = d.lastFailureAt && (!d.lastSuccessAt || d.lastFailureAt > d.lastSuccessAt)
                  return (
                    <li
                      key={d.id}
                      data-push-device-row={d.id}
                      data-enabled={d.enabled}
                      className={
                        "flex flex-col gap-3 rounded-xl border border-white/60 bg-white/55 p-3 shadow-[0_10px_30px_-20px_rgba(30,41,99,0.35)] backdrop-blur-md dark:border-white/10 dark:bg-white/[0.04] sm:flex-row sm:items-center " +
                        (d.enabled ? "" : "opacity-60")
                      }
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span
                          className={
                            "flex size-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold " +
                            (d.enabled && index === 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")
                          }
                          aria-label={d.enabled ? `${index + 1}순위` : "꺼짐"}
                        >
                          {d.enabled ? index + 1 : <HugeiconsIcon icon={KIND_ICON[kind]} size={16} aria-hidden />}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                            <HugeiconsIcon icon={KIND_ICON[kind]} size={15} aria-hidden className="text-muted-foreground" />
                            <span data-device-name className="min-w-0 [overflow-wrap:anywhere]">{d.name}</span>
                            {mine === d.key && (
                              <span className="rounded-full border border-primary/30 bg-primary/10 px-1.5 py-px text-[10.5px] text-primary">이 기기</span>
                            )}
                            {d.active && (
                              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-px text-[10.5px] text-emerald-700 dark:text-emerald-300">
                                쓰는 중
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {DEVICE_KIND_LABEL[kind]} · {day(d.createdAt)} 등록 ·{" "}
                            {d.lastReceivedAt ? `마지막 도착 ${when(d.lastReceivedAt)}` : "도착 기록 없음"}
                          </p>
                          {failed && (
                            <p className="text-xs text-destructive">
                              {when(d.lastFailureAt!)} 실패 · {FAILURE_LABEL[d.lastFailureReason ?? ""] ?? d.lastFailureReason}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-1 min-[360px]:pl-11 sm:shrink-0 sm:pl-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="touch-target size-10"
                          aria-label={`${d.name} 위로`}
                          disabled={!d.enabled || index <= 0 || busy !== null}
                          onClick={() => void move(index, -1)}
                        >
                          <HugeiconsIcon icon={ArrowUp01Icon} size={16} aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="touch-target size-10"
                          aria-label={`${d.name} 아래로`}
                          disabled={!d.enabled || index === on.length - 1 || busy !== null}
                          onClick={() => void move(index, 1)}
                        >
                          <HugeiconsIcon icon={ArrowDown01Icon} size={16} aria-hidden />
                        </Button>
                        <Button
                          variant="outline"
                          className="touch-target h-10 px-3"
                          disabled={busy !== null}
                          onClick={() => void test(d)}
                        >
                          시험
                        </Button>
                        <Switch
                          className="mx-1.5"
                          checked={d.enabled}
                          disabled={busy !== null}
                          onCheckedChange={(v) => void setEnabled(d, v)}
                          aria-label={`${d.name} 알림 받기`}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          className="touch-target size-10 text-destructive hover:text-destructive"
                          aria-label={`${d.name} 지우기`}
                          disabled={busy !== null}
                          onClick={() => void remove(d)}
                        >
                          <HugeiconsIcon icon={Delete02Icon} size={16} aria-hidden />
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
