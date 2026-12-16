"use client"

// 마이 → 알림 설정 「옴니스가 먼저 묻는 것」 — 종류별 스위치만. 받는 종류만 보인다(완료 확인: OMNIS_PROACTIVE · proactive.users, 분류 확인: OMNIS_ASK · ask.users).
// 끄면 그 종류는 보내지 않는다(쌓인 것도 거둔다). 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { useRef, useState } from "react"
import { toast } from "sonner"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import { apiUrl } from "@/lib/base-path"
import { PROMPT_KIND_LABEL, type PromptKind } from "@/lib/schemas/omnis-prompt"

type Kinds = { kind: PromptKind; on: boolean }[]

export function PromptKinds({ initial }: { initial: Kinds }) {
  const [kinds, setKinds] = useState(initial)
  const saving = useRef(false)

  async function toggle(kind: PromptKind, on: boolean) {
    if (saving.current) return
    saving.current = true
    const before = kinds
    setKinds(kinds.map((k) => (k.kind === kind ? { ...k, on } : k)))
    try {
      const res = await fetch(apiUrl("/api/omnis/prompt-prefs"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, on }),
      })
      if (!res.ok) throw new Error()
      setKinds(((await res.json()) as { kinds: Kinds }).kinds)
    } catch {
      setKinds(before)
      toast.error("설정을 바꾸지 못했습니다.")
    } finally {
      saving.current = false
    }
  }

  return (
    <Card data-prompt-kinds>
      <CardHeader>
        <CardTitle className="text-base">옴니스가 먼저 묻는 것</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y rounded-lg border border-border">
          {kinds.map((k) => (
            <li key={k.kind}>
              <label className="flex min-h-[52px] cursor-pointer items-center justify-between gap-3 px-3 py-2.5">
                <span className="text-sm font-medium">{PROMPT_KIND_LABEL[k.kind]}</span>
                <Switch checked={k.on} onCheckedChange={(v) => void toggle(k.kind, v)} aria-label={PROMPT_KIND_LABEL[k.kind]} />
              </label>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
