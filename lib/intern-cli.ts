// 인턴 CLI(scripts/intern.ts · scripts/invite.ts)의 순수 부분 — 인자 읽기 · 값 검사. DB 를 읽지 않는다. 시험: lib/intern-cli.test.ts
// 설계: omnis-reports/intern-role-design-261209.md §2-5 · §2-6
import { isGrantKind, untilFromSeoulDate, GRANT_KINDS, type GrantKind } from "@/lib/access/intern-policy"
import { normalizeLoginName } from "@/lib/login-attempts"
import { normalizeNasPath } from "@/lib/nas"

/** 값을 받는 인자 */
const VALUE_FLAGS = new Set(["user", "kind", "target", "note", "by", "id", "name", "role", "until", "expires", "email", "position", "department"])
/** 값 없이 켜는 인자 */
const BOOL_FLAGS = new Set(["apply", "prod"])

export type Flags = Record<string, string | true>

export interface ParsedArgs {
  cmd: string | null
  flags: Flags
  errors: string[]
}

/** `명령 --키 값 --키=값 --apply` — 모르는 인자 · 값이 빠진 인자는 errors 에 담는다 */
export function parseArgv(argv: readonly string[]): ParsedArgs {
  const flags: Flags = {}
  const errors: string[] = []
  let cmd: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--") continue
    if (!a.startsWith("--")) {
      if (cmd === null) cmd = a
      else errors.push(`알 수 없는 인자: ${a}`)
      continue
    }
    const eq = a.indexOf("=")
    const key = a.slice(2, eq === -1 ? undefined : eq)
    if (BOOL_FLAGS.has(key)) {
      if (eq !== -1) errors.push(`--${key} 는 값을 받지 않는다`)
      flags[key] = true
      continue
    }
    if (!VALUE_FLAGS.has(key)) {
      errors.push(`알 수 없는 인자: --${key}`)
      continue
    }
    const value = eq !== -1 ? a.slice(eq + 1) : argv[i + 1]
    if (value === undefined || (eq === -1 && value.startsWith("--"))) {
      errors.push(`--${key} 에 값이 없다`)
      continue
    }
    if (eq === -1) i++
    if (key in flags) errors.push(`--${key} 를 두 번 줬다`)
    flags[key] = value
  }
  return { cmd, flags, errors }
}

const str = (f: Flags, k: string): string | null => {
  const v = f[k]
  if (typeof v !== "string") return null
  const t = v.normalize("NFC").trim()
  return t || null
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = <T>(error: string): Result<T> => ({ ok: false, error })

/** grant target 을 다듬는다 — nas_folder 는 NAS 경로 규칙(lib/nas.ts)으로, 나머지는 앞뒤 공백만 */
export function normalizeTarget(kind: GrantKind, raw: string): Result<string> {
  const t = raw.normalize("NFC").trim()
  if (!t) return fail("--target 이 비었다")
  if (kind !== "nas_folder") return { ok: true, value: t }
  // normalizeNasPath 는 .. 를 거절하고 공유폴더(HADD Science) 밖도 거절한다
  const p = normalizeNasPath(t)
  return p ? { ok: true, value: p } : fail(`NAS 경로가 아니다(공유폴더 「HADD Science」 아래, .. 없이): ${raw}`)
}

export interface GrantSpec {
  /** 사람 이름, 또는 "all"(인턴 전체) */
  user: string
  kind: GrantKind
  target: string
  note: string | null
  by: string | null
}

const kindError = (k: string | null) => `--kind 는 ${GRANT_KINDS.join(" | ")} 중 하나${k ? `(받은 값: ${k})` : ""}`

export function grantSpec(f: Flags): Result<GrantSpec> {
  const user = str(f, "user")
  const kind = str(f, "kind")
  const target = str(f, "target")
  if (!user) return fail("--user <이름|all> 이 필요하다")
  if (!kind || !isGrantKind(kind)) return fail(kindError(kind))
  if (!target) return fail("--target 이 필요하다")
  const t = normalizeTarget(kind, target)
  if (!t.ok) return t
  return { ok: true, value: { user: normalizeLoginName(user), kind, target: t.value, note: str(f, "note"), by: str(f, "by") } }
}

export type RevokeSpec =
  | { by: string | null; id: string }
  | { by: string | null; user: string; kind: GrantKind; target: string }

/** --id 하나, 또는 --user · --kind · --target 셋. 둘을 섞지 않는다 */
export function revokeSpec(f: Flags): Result<RevokeSpec> {
  const id = str(f, "id")
  const by = str(f, "by")
  const triple = ["user", "kind", "target"].filter((k) => str(f, k))
  if (id && triple.length) return fail("--id 와 --user/--kind/--target 은 함께 쓰지 않는다")
  if (id) return { ok: true, value: { id, by } }
  const g = grantSpec(f)
  if (!g.ok) return fail(`--id 또는 --user · --kind · --target 셋이 필요하다 — ${g.error}`)
  return { ok: true, value: { user: g.value.user, kind: g.value.kind, target: g.value.target, by } }
}

const DURATION = /^(\d{1,4})([dhm])$/
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000 } as const
/** 초대 링크가 살아 있을 수 있는 가장 긴 시간 */
export const MAX_INVITE_MS = 30 * UNIT_MS.d

/** "7d" · "12h" · "30m" → 밀리초. 0 이거나 30일을 넘으면 null */
export function parseDuration(raw: string): number | null {
  const m = DURATION.exec(raw.trim())
  if (!m) return null
  const ms = Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS]
  return ms > 0 && ms <= MAX_INVITE_MS ? ms : null
}

export interface InviteSpec {
  name: string
  role: "INTERN" | "MEMBER"
  /** 이 시각부터 막는다(서울 날짜의 다음 날 0시). 직원은 비울 수 있다 */
  accessUntil: Date | null
  expiresAt: Date
  email: string | null
  position: string | null
  department: string | null
  by: string | null
}

export function inviteSpec(f: Flags, now = new Date()): Result<InviteSpec> {
  const name = str(f, "name")
  if (!name) return fail("--name 이 필요하다")
  const roleRaw = str(f, "role")?.toLowerCase()
  if (roleRaw !== "intern" && roleRaw !== "member") return fail("--role 은 intern 또는 member")
  const role = roleRaw === "intern" ? "INTERN" : "MEMBER"
  const untilRaw = str(f, "until")
  if (role === "INTERN" && !untilRaw) return fail("인턴은 --until YYYY-MM-DD(마지막 날)이 필요하다")
  let accessUntil: Date | null = null
  if (untilRaw) {
    try {
      accessUntil = untilFromSeoulDate(untilRaw)
    } catch (e) {
      return fail((e as Error).message)
    }
    if (accessUntil.getTime() <= now.getTime()) return fail(`--until 이 이미 지났다: ${untilRaw}`)
  }
  const expiresRaw = str(f, "expires") ?? "7d"
  const expiresMs = parseDuration(expiresRaw)
  if (expiresMs === null) return fail(`--expires 는 7d · 12h · 30m 꼴, 30일 이하: ${expiresRaw}`)
  const email = str(f, "email")
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(`메일 주소가 아니다: ${email}`)
  return {
    ok: true,
    value: {
      name: normalizeLoginName(name),
      role,
      accessUntil,
      expiresAt: new Date(now.getTime() + expiresMs),
      email,
      position: str(f, "position"),
      department: str(f, "department"),
      by: str(f, "by"),
    },
  }
}

const SEOUL_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" })
const SEOUL_TIME = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })

/** accessUntil → 마지막 날(서울). untilFromSeoulDate 의 거꿀 — 2027-02-25 00:00 KST → "2027-02-24" */
export const lastDayOf = (accessUntil: Date): string => SEOUL_DATE.format(new Date(accessUntil.getTime() - 1))

/** 서울 시각 "YYYY-MM-DD HH:mm" */
export const seoulTime = (d: Date): string => SEOUL_TIME.format(d)
