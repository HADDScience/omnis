"use client"

import { useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { apiUrl } from "@/lib/base-path"
import { SOURCE_LABEL, type FlagState, type PeopleState } from "@/lib/flags-rules"

interface Person {
  id: string
  name: string
}

interface State {
  flags: FlagState[]
  people: PeopleState[]
  /** 쓰기용 토큰이 있나 — 없으면 바꾸는 단추를 그리지 않는다 */
  writable: boolean
}

const SECTION = "glass rounded-2xl p-4"
const ENV = "__env"
const pill = (on: boolean) =>
  `min-h-[44px] rounded-full border px-3.5 text-sm transition-colors disabled:opacity-60 md:min-h-8 md:text-xs ${on ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted"}`

async function put(body: unknown): Promise<State & { changed: boolean }> {
  const res = await fetch(apiUrl("/api/admin/flags"), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const j = (await res.json().catch(() => null)) as (State & { changed: boolean; error?: string }) | null
  if (!res.ok || !j) throw new Error(j?.error ?? `저장하지 못했습니다 (${res.status})`)
  return j
}

/** 관리자 › 스위치 — 스위치마다 값 고르기, 사람 대상 고르기. 누르면 바로 저장된다 */
export function FlagsSection({ initial, members }: { initial: State; members: Person[] }) {
  const [state, setState] = useState<State>(initial)
  const [busy, setBusy] = useState<string | null>(null)

  async function save(id: string, body: unknown) {
    setBusy(id)
    try {
      const r = await put(body)
      setState({ flags: r.flags, people: r.people, writable: r.writable })
      toast.success(r.changed ? "저장했어요" : "바뀐 것이 없어요")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "저장하지 못했습니다")
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <section aria-labelledby="admin-flags-title" className={SECTION} data-admin-flags data-flags-writable={state.writable ? "1" : "0"}>
        <h2 id="admin-flags-title" className="text-base font-semibold">기능 스위치</h2>
        <ul className="mt-3 flex flex-col divide-y divide-border/60">
          {state.flags.map((f) => {
            const chosen = f.source === "setting" ? f.value : ENV
            return (
              <li key={f.key} data-flag={f.key} data-flag-value={f.value} data-flag-source={f.source} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 md:flex-row md:items-center md:justify-between">
                <div className="min-w-0">
                  <div className="text-sm font-medium">{f.label}</div>
                  <div className="text-[12px] text-muted-foreground">
                    <code>{f.key}</code> · {f.valueLabels[f.value] ?? f.value} · {SOURCE_LABEL[f.source]}
                  </div>
                </div>
                {state.writable && <div role="group" aria-label={f.label} className="flex flex-wrap gap-1.5">
                  <button type="button" data-flag-choice={ENV} aria-pressed={chosen === ENV} disabled={busy === f.key} className={pill(chosen === ENV)} onClick={() => chosen !== ENV && save(f.key, { kind: "flag", key: f.key, value: null })}>
                    {SOURCE_LABEL[f.envSource]}({f.valueLabels[f.envValue] ?? f.envValue})
                  </button>
                  {f.values.map((v) => (
                    <button key={v} type="button" data-flag-choice={v} aria-pressed={chosen === v} disabled={busy === f.key} className={pill(chosen === v)} onClick={() => chosen !== v && save(f.key, { kind: "flag", key: f.key, value: v })}>
                      {f.valueLabels[v] ?? v}
                    </button>
                  ))}
                </div>}
              </li>
            )
          })}
        </ul>
      </section>

      {state.people.map((p) => (
        <PeopleBox key={p.key} p={p} members={members} writable={state.writable} busy={busy === p.key} onSave={(value) => save(p.key, { kind: "people", key: p.key, value })} />
      ))}
    </>
  )
}

function PeopleBox({ p, members, writable, busy, onSave }: { p: PeopleState; members: Person[]; writable: boolean; busy: boolean; onSave: (v: { ids: string[]; all: boolean } | null) => void }) {
  const [ids, setIds] = useState<string[]>(p.ids)
  const [all, setAll] = useState(p.all)
  const [seen, setSeen] = useState(p)
  if (seen !== p) {
    // 저장 뒤 서버 값으로 다시 맞춘다
    setSeen(p)
    setIds(p.ids)
    setAll(p.all)
  }
  const dirty = p.source !== "setting" || all !== p.all || ids.length !== p.ids.length || ids.some((id) => !p.ids.includes(id))
  const name = new Map(members.map((m) => [m.id, m.name]))
  const envText = p.envAll ? "전원" : p.envIds.length ? p.envIds.map((id) => name.get(id) ?? id).join(", ") : "아무도 없음"
  const titleId = `admin-people-${p.key.replace(/\W/g, "-")}`

  return (
    <section aria-labelledby={titleId} className={SECTION} data-flag-people={p.key} data-flag-source={p.source}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={titleId} className="text-base font-semibold">{p.label}</h2>
        <span className="text-[12px] text-muted-foreground">{SOURCE_LABEL[p.source]}</span>
      </div>
      {!writable && (
        <p className="mt-2 text-sm" data-flag-people-value>
          {p.all ? "전원" : p.ids.length ? p.ids.map((id) => name.get(id) ?? id).join(", ") : "아무도 없음"}
        </p>
      )}
      {writable && <><div className="mt-3 flex flex-wrap gap-2">
        {p.allowAll && (
          <button type="button" data-flag-person="*" aria-pressed={all} className={pill(all)} onClick={() => setAll((v) => !v)}>
            전원
          </button>
        )}
        {members.map((m) => {
          const on = all || ids.includes(m.id)
          return (
            <button key={m.id} type="button" data-flag-person={m.name} aria-pressed={on} disabled={all} className={pill(on)} onClick={() => setIds((r) => (r.includes(m.id) ? r.filter((x) => x !== m.id) : [...r, m.id]))}>
              {m.name}
            </button>
          )
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={busy || !dirty} onClick={() => onSave({ ids: all ? [] : ids, all })} data-flag-people-save>
          저장
        </Button>
        {p.source === "setting" && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onSave(null)} data-flag-people-reset>
            {p.envIds.length || p.envAll ? "환경변수" : "기본값"}({envText})
          </Button>
        )}
      </div></>}
    </section>
  )
}
