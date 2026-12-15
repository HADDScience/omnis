// 기능 스위치 — 재배포 없이 켜고 끈다. 저장소는 Vercel Global Config(회사 팀 hadd-science 의 omnis-switch).
// 정의 · 값 고르기 규칙은 lib/flags-rules.ts(순수).
//
// 읽기: GLOBAL_CONFIG 연결 문자열 → 항목 flags · flag_people 를 한 번에(getAll). 인스턴스마다 30초 캐시.
//       연결이 없거나 읽기가 실패 · 1.5초를 넘으면 환경변수 → 기본값(지금 동작). 스위치 때문에 글쓰기 · 크론이 멈추지 않게.
// 쓰기: Vercel REST API(PATCH /v1/global-config/{id}/items) — VERCEL_FLAGS_TOKEN(회사 팀 범위)이 있을 때만.
//       없으면 화면 · 도구는 읽기만 된다. 바꿀 때마다 ActivityLog(flag.changed)에 남긴다.
// 시험: 읽기 함수 주입(setFlagsReader), e2e 는 GLOBAL_CONFIG · FLAGS_VERCEL_API 를 가짜 서버로.
// 계획: mydocs/plans/2026-12-04-remote-flags.md
//
// 값을 두는 곳(2026-12-15 정우창 결정 — AGENTS.md 「값을 두는 곳」):
//   스위치(여기) — 운영 중 재배포 없이 사람이 바꾸는 동작 값: 단계 올리기 off/dry/on · 비상 끄기 · 대상자 목록 · 모델 고르기.
//                  비밀이 아니고, 바꾼 기록이 남고, 읽기 실패로 기본값에 가도 안전해야 한다.
//   환경변수     — 키 · 토큰 · 암호화 키, 연결 주소 · 외부 주소 · 팀 ID, 운영 · 미리보기 · 로컬이 달라야 하는 값, 바뀌면 코드 · 마이그레이션이 따라가야 하는 값.
//   DB           — 사람마다 다른 설정 · 업무 데이터(AI 예산 한도, 개인 알림 등). 스위치로 만들지 않는다.
// 값 하나는 한 곳에만. 스위치 키는 flag() · flagEnv() · people() 로만 읽는다 — 이 파일들 밖에서 process.env 로 읽으면
// lib/flags-env-guard.test.ts 가 실패한다.
import { prisma } from "@/lib/db"
import { writeActivity } from "@/lib/api"
import {
  FLAG_DEFS, PEOPLE_DEFS, STORE_FLAGS, STORE_PEOPLE, effectiveEnv, flagDef, flagValueLabel, peopleDef, resolveFlag, resolvePeople,
  storeIdFromConnection, withEntry, type FlagState, type PeopleState,
} from "@/lib/flags-rules"

export const FLAG_CACHE_MS = 30_000
const READ_TIMEOUT_MS = 1_500
/** 스토어를 가진 팀 — 토큰도 이 팀 범위로 만든다 */
const TEAM = () => process.env.FLAGS_VERCEL_TEAM || "hadd-science"
const API = () => (process.env.FLAGS_VERCEL_API || "https://api.vercel.com").replace(/\/$/, "")
const conn = () => process.env.GLOBAL_CONFIG || process.env.EDGE_CONFIG || undefined

type StoreItems = { flags?: unknown; people?: unknown }
type Reader = () => Promise<StoreItems>

async function readStore(): Promise<StoreItems> {
  const c = conn()
  if (!c) return {}
  const { createClient } = await import("@vercel/global-config")
  const all = await createClient(c, { disableDevelopmentCache: true }).getAll([STORE_FLAGS, STORE_PEOPLE])
  return { flags: all?.[STORE_FLAGS], people: all?.[STORE_PEOPLE] }
}

let reader: Reader = readStore
/** 시험용 — 읽기 함수를 바꾼다. null 이면 실제 스토어 */
export function setFlagsReader(r: Reader | null): void {
  reader = r ?? readStore
  invalidateFlags()
}

interface Snapshot {
  at: number
  flags: FlagState[]
  people: PeopleState[]
  env: Record<string, string | undefined>
  /** 스토어를 읽었나(false 면 환경변수 · 기본값만) */
  storeOk: boolean
}

/** 이 인스턴스가 방금 쓴 값 — 스토어 전파(최대 10초)를 기다리는 동안 읽기 위에 덮는다 */
const PIN_MS = 15_000
let pins: { item: "flags" | "people"; entry: string; value: unknown; until: number }[] = []

function build(items: StoreItems, storeOk: boolean): Snapshot {
  const env = process.env
  pins = pins.filter((x) => x.until > Date.now())
  let f = (items.flags && typeof items.flags === "object" ? items.flags : {}) as Record<string, unknown>
  let p = (items.people && typeof items.people === "object" ? items.people : {}) as Record<string, unknown>
  for (const x of pins) {
    if (x.item === "flags") f = withEntry(f, x.entry, x.value)
    else p = withEntry(p, x.entry, x.value)
  }
  const flags = FLAG_DEFS.map((d) => resolveFlag(d, f[d.key], env))
  const people = PEOPLE_DEFS.map((d) => resolvePeople(d, p[d.key], env))
  return { at: Date.now(), flags, people, env: effectiveEnv(flags, people, env), storeOk }
}

function timeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("flags read timed out")), ms)
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)))
  })
}

let cache: Snapshot | null = null
let inflight: Promise<Snapshot> | null = null

async function snapshot(): Promise<Snapshot> {
  if (cache && Date.now() - cache.at < FLAG_CACHE_MS) return cache
  inflight ??= timeout(reader(), READ_TIMEOUT_MS)
    .then((items) => build(items, true))
    .catch((e) => {
      // 실패도 30초 캐시 — 스토어가 아플 때 요청마다 두드려 읽기 한도를 쓰지 않게
      console.error("[flags] Global Config 읽기 실패 — 환경변수로 간다", e instanceof Error ? e.message : e)
      return build({}, false)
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

/** 쓰기가 되나 — 토큰과 스토어 id 가 다 있어야 한다 */
export function flagsWritable(): boolean {
  return Boolean(process.env.VERCEL_FLAGS_TOKEN && storeIdFromConnection(conn()))
}

export interface FlagsView {
  flags: FlagState[]
  people: PeopleState[]
  writable: boolean
  storeOk: boolean
}

/** 관리자 화면 · get_flags — 캐시를 비우고 지금 값 */
export async function loadFlags(): Promise<FlagsView> {
  invalidateFlags()
  const s = await snapshot()
  return { flags: s.flags, people: s.people, writable: flagsWritable(), storeOk: s.storeOk }
}

export type SetResult = { ok: true; changed: boolean; before: string; after: string } | { ok: false; error: string }

const NOT_WRITABLE = "쓰기용 Vercel 토큰(VERCEL_FLAGS_TOKEN)이 없어 읽기만 됩니다"

/** REST 로 항목 하나를 바로 읽는다(전파를 기다리지 않는다) — 다른 칸을 덮지 않으려고 쓰기 직전에 */
async function restItem(id: string, key: string): Promise<unknown> {
  const r = await fetch(`${API()}/v1/global-config/${id}/item/${key}?teamId=${encodeURIComponent(TEAM())}`, {
    headers: { Authorization: `Bearer ${process.env.VERCEL_FLAGS_TOKEN}` },
    cache: "no-store",
  })
  if (r.status === 404) return null
  if (!r.ok) throw new Error(`Global Config 읽기 ${r.status}`)
  return ((await r.json()) as { value?: unknown }).value ?? null
}

async function restUpsert(id: string, key: string, value: unknown): Promise<void> {
  const r = await fetch(`${API()}/v1/global-config/${id}/items?teamId=${encodeURIComponent(TEAM())}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${process.env.VERCEL_FLAGS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ operation: "upsert", key, value }] }),
  })
  if (!r.ok) throw new Error(`Global Config 쓰기 ${r.status}`)
}

/** 항목 안 한 칸을 바꾼다. 실패는 문구로 */
async function writeEntry(item: string, entry: string, value: unknown): Promise<string | null> {
  const id = storeIdFromConnection(conn())
  if (!process.env.VERCEL_FLAGS_TOKEN || !id) return NOT_WRITABLE
  try {
    await restUpsert(id, item, withEntry(await restItem(id, item), entry, value))
    pins.push({ item: item === STORE_FLAGS ? "flags" : "people", entry, value, until: Date.now() + PIN_MS })
    return null
  } catch (e) {
    console.error("[flags] Global Config 쓰기 실패", e instanceof Error ? e.message : e)
    return "Global Config 에 쓰지 못했습니다 — 토큰 · 팀 범위를 확인하세요"
  }
}

/** value 가 null 이면 저장값을 지워(null) 환경변수 · 기본값으로 돌아간다 */
export async function setFlag(key: string, value: string | null, by: string): Promise<SetResult> {
  const def = flagDef(key)
  if (!def) return { ok: false, error: `모르는 스위치: ${key}` }
  if (value !== null && !def.values.includes(value)) return { ok: false, error: `${def.label} 값은 ${def.values.join(" · ")} 중 하나입니다` }
  if (!flagsWritable()) return { ok: false, error: NOT_WRITABLE }
  const now = (await loadFlags()).flags.find((f) => f.key === key)!
  const show = (v: string, src: string) => `${flagValueLabel(def, v)}${src === "setting" ? "" : ` · ${src === "env" ? "환경변수" : "기본값"}`}`
  const before = show(now.value, now.source)
  const after = value === null ? show(now.envValue, now.envSource) : show(value, "setting")
  if (value === null ? now.source !== "setting" : now.source === "setting" && now.value === value) return { ok: true, changed: false, before, after }
  const err = await writeEntry(STORE_FLAGS, key, value)
  if (err) return { ok: false, error: err }
  invalidateFlags()
  await writeActivity({
    userId: by, action: "flag.changed", entity: "GlobalConfig", entityId: `${STORE_FLAGS}.${key}`,
    title: `스위치 ${def.label}: ${before} → ${after}`,
    metadata: { key, before: now.source === "setting" ? now.value : null, after: value, fallback: now.envValue },
  })
  return { ok: true, changed: true, before, after }
}

/** next 가 null 이면 저장값을 지운다. all 은 allowAll 인 대상만 */
export async function setPeople(key: string, next: { ids: string[]; all: boolean } | null, by: string): Promise<SetResult> {
  const def = peopleDef(key)
  if (!def) return { ok: false, error: `모르는 대상: ${key}` }
  if (next?.all && !def.allowAll) return { ok: false, error: `${def.label}에는 전원을 고를 수 없습니다` }
  if (!flagsWritable()) return { ok: false, error: NOT_WRITABLE }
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
  const err = await writeEntry(STORE_PEOPLE, key, next ? (next.all ? ["*", ...ids] : ids) : null)
  if (err) return { ok: false, error: err }
  invalidateFlags()
  await writeActivity({
    userId: by, action: "flag.changed", entity: "GlobalConfig", entityId: `${STORE_PEOPLE}.${key}`,
    title: `대상 ${def.label}: ${before} → ${after}`,
    metadata: { key, before: now.source === "setting" ? { all: now.all, ids: now.ids } : null, after: next ? { all: next.all, ids } : null },
  })
  return { ok: true, changed: true, before, after }
}
