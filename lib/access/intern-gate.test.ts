/**
 * 인턴 문 — 인턴 세션을 받는 API 는 `authWithIntern` 을 import 한 라우트뿐이다(lib/auth.ts 의 auth() 는 인턴에게 null).
 * 그 라우트 목록과 권한 표(INTERN_API)가 서로 맞는지 본다. 한쪽만 고치면 여기서 깨진다. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { INTERN_API, pathMatches } from "./intern-policy"

const API = join(process.cwd(), "app/api")
const SAMPLE_ID = "00000000-0000-4000-8000-000000000000"
// 세션을 아예 보지 않거나(헬스 · 상태 · 초대) NextAuth 자신인 라우트
const NO_SESSION = new Set(["auth/[...nextauth]", "health", "status", "invite/[token]"])
// 세션 확인을 라이브러리로 미룬 라우트 — 그 라이브러리가 authWithIntern 을 쓴다
const VIA_LIB: Record<string, string> = { "uploads/r2/abort": "lib/r2/route.ts", "uploads/r2/sign": "lib/r2/route.ts", "uploads/r2/state": "lib/r2/route.ts", "agent/steps/[stepId]/mail-send": "lib/mail/guard.ts" }

function routes(): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p)
      else if (f === "route.ts") out.push(relative(API, d))
    }
  }
  walk(API)
  return out.sort()
}

const asPath = (dir: string) => dir.replace(/\[\[?\.{0,3}[^\]]+\]?\]/g, SAMPLE_ID)
const allowed = (dir: string) => INTERN_API.some((r) => pathMatches(r.path, asPath(dir)))
const usesInternAuth = (file: string) => /authWithIntern/.test(readFileSync(join(process.cwd(), file), "utf8"))

test("authWithIntern 을 쓰는 라우트는 모두 INTERN_API 안에 있다", () => {
  const stray = routes().filter((d) => usesInternAuth(join("app/api", d, "route.ts")) && !allowed(d))
  assert.deepEqual(stray, [])
})

test("INTERN_API 에 든 라우트는 인턴 세션을 받는다(받지 않으면 표가 거짓말을 한다)", () => {
  const dead = routes().filter((d) => allowed(d) && !NO_SESSION.has(d) && !usesInternAuth(VIA_LIB[d] ?? join("app/api", d, "route.ts")))
  assert.deepEqual(dead, [])
})

test("INTERN_API 의 줄마다 맞는 라우트가 하나 이상 있다", () => {
  const all = routes().map(asPath)
  const orphan = INTERN_API.filter((r) => !all.some((p) => pathMatches(r.path, p))).map((r) => r.path)
  assert.deepEqual(orphan, [])
})
