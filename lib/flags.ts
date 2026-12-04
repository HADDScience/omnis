// 기능 스위치 — 재배포 없이 켜고 끈다(AppSetting). 정의 · 값 고르기 규칙은 lib/flags-rules.ts(순수).
// 읽기: 30초 캐시 — 요청마다 DB 를 읽지 않는다. 바꾸면 같은 인스턴스는 바로, 다른 인스턴스는 30초 안에 따라온다.
// 쓰기: 관리자 화면(/admin/flags) · 도구(set_flag)가 같은 setFlag · setPeople 을 부르고 활동 기록을 남긴다.
import { prisma } from "@/lib/db"
import { writeActivity } from "@/lib/api"
import { writeSetting } from "@/lib/app-settings"
import {
  FLAG_DEFS, PEOPLE_DEFS, effectiveEnv, flagDef, flagSettingKey, flagValueLabel, peopleDef, resolveFlag, resolvePeople,
  type FlagState, type PeopleState,
} from "@/lib/flags-rules"

export const FLAG_CACHE_MS = 30_000

interface Snapshot {
  at: number
  flags: FlagState[]
  people: PeopleState[]
  env: Record<string, string | undefined>
}

let cache: Snapshot | null = null
let inflight: Promise<Snapshot> | null = null

const SETTING_KEYS = [...FLAG_DEFS.map((d) => flagSettingKey(d.key)), ...PEOPLE_DEFS.map((d) => d.setting)]

async function load(): Promise<Snapshot> {
  const rows = await prisma.appSetting.findMany({ where: { key: { in: SETTING_KEYS } }, select: { key: true, value: true } })
  const stored = new Map(rows.map((r) => [r.key, r.value as unknown]))
  const env = process.env
  const flags = FLAG_DEFS.map((d) => resolveFlag(d, stored.get(flagSettingKey(d.key)), env))
  const people = PEOPLE_DEFS.map((d) => resolvePeople(d, stored.get(d.setting), env))
  return { at: Date.now(), flags, people, env: effectiveEnv(flags, people, env) }
}

/** DB 를 못 읽으면 환경변수만으로(지금 동작) — 스위치 하나 때문에 글쓰기 · 크론이 멈추지 않게 */
async function snapshot(): Promise<Snapshot> {
  if (cache && Date.now() - cache.at < FLAG_CACHE_MS) return cache
  inflight ??= load()
    .catch((e) => {
      console.error("[flags] AppSetting 읽기 실패 — 환경변수로 간다", e)
      const flags = FLAG_DEFS.map((d) => resolveFlag(d, undefined, process.env))
      const people = PEOPLE_DEFS.map((d) => resolvePeople(d, undefined, process.env))
      return { at: Date.now(), flags, people, env: effectiveEnv(flags, people, process.env) }
    })
    .then((s) => (cache = s))
    .finally(() => (inflight = null))
  return inflight
}

export function invalidateFlags(): void {
  cache = null
}

/** 쓰는 쪽 파서(classifyConfig · collectMode · surveyAllowed)에 넘길 env — 스위치 자리만 고른 값으로 바뀐다 */
export async function flagEnv(): Promise<Record<string, string | undefined>> {
  return (await snapshot()).env
}

/** 스위치 하나의 지금 값 */
export async function flag(key: string): Promise<string> {
  const s = (await snapshot()).flags.find((f) => f.key === key)
  if (!s) throw new Error(`모르는 스위치: ${key}`)
  return s.value
}

/** 사람 단위 대상의 지금 값 */
export async function people(key: string): Promise<PeopleState> {
  const s = (await snapshot()).people.find((p) => p.key === key)
  if (!s) throw new Error(`모르는 대상: ${key}`)
  return s
}

/** 관리자 화면 · get_flags — 캐시를 거치지 않고 지금 DB 값 */
export async function loadFlags(): Promise<{ flags: FlagState[]; people: PeopleState[] }> {
  invalidateFlags()
  const s = await snapshot()
  return { flags: s.flags, people: s.people }
}

export type SetResult = { ok: true; changed: boolean; before: string; after: string } | { ok: false; error: string }

async function deleteSetting(key: string): Promise<void> {
  await prisma.appSetting.deleteMany({ where: { key } })
}

/** value 가 null 이면 저장값을 지워 환경변수 · 기본값으로 돌아간다 */
export async function setFlag(key: string, value: string | null, by: string): Promise<SetResult> {
  const def = flagDef(key)
  if (!def) return { ok: false, error: `모르는 스위치: ${key}` }
  if (value !== null && !def.values.includes(value)) return { ok: false, error: `${def.label} 값은 ${def.values.join(" · ")} 중 하나입니다` }
  const now = (await loadFlags()).flags.find((f) => f.key === key)!
  const show = (v: string, src: string) => `${flagValueLabel(def, v)}${src === "setting" ? "" : ` · ${src === "env" ? "환경변수" : "기본값"}`}`
  const before = show(now.value, now.source)
  const after = value === null ? show(now.envValue, now.envSource) : show(value, "setting")
  if (value === null ? now.source !== "setting" : now.source === "setting" && now.value === value) return { ok: true, changed: false, before, after }
  if (value === null) await deleteSetting(flagSettingKey(key))
  else await writeSetting(flagSettingKey(key), value, by)
  invalidateFlags()
  await writeActivity({
    userId: by, action: "flag.changed", entity: "AppSetting", entityId: flagSettingKey(key),
    title: `스위치 ${def.label}: ${before} → ${after}`,
    metadata: { key, before: now.source === "setting" ? now.value : null, after: value, fallback: now.envValue },
  })
  return { ok: true, changed: true, before, after }
}

/** ids 가 null 이면 저장값을 지운다. all 은 allowAll 인 대상만 */
export async function setPeople(key: string, next: { ids: string[]; all: boolean } | null, by: string): Promise<SetResult> {
  const def = peopleDef(key)
  if (!def) return { ok: false, error: `모르는 대상: ${key}` }
  if (next?.all && !def.allowAll) return { ok: false, error: `${def.label}에는 전원을 고를 수 없습니다` }
  const ids = next ? [...new Set(next.ids.filter(Boolean))] : []
  if (ids.length) {
    const found = await prisma.user.count({ where: { id: { in: ids } } })
    if (found !== ids.length) return { ok: false, error: "없는 사람이 들어 있습니다" }
  }
  const now = (await loadFlags()).people.find((p) => p.key === key)!
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...now.ids, ...now.envIds, ...ids] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  const show = (all: boolean, list: string[]) => (all ? "전원" : list.length ? list.map((id) => names.get(id) ?? id).join(", ") : "아무도 없음")
  const before = show(now.all, now.ids)
  const after = next ? show(next.all, ids) : show(now.envAll, now.envIds)
  const same = next ? now.source === "setting" && now.all === next.all && now.ids.length === ids.length && ids.every((id) => now.ids.includes(id)) : now.source !== "setting"
  if (same) return { ok: true, changed: false, before, after }
  if (next) await writeSetting(def.setting, next.all ? ["*", ...ids] : ids, by)
  else await deleteSetting(def.setting)
  invalidateFlags()
  await writeActivity({
    userId: by, action: "flag.changed", entity: "AppSetting", entityId: def.setting,
    title: `대상 ${def.label}: ${before} → ${after}`,
    metadata: { key, before: now.source === "setting" ? { all: now.all, ids: now.ids } : null, after: next ? { all: next.all, ids } : null },
  })
  return { ok: true, changed: true, before, after }
}
