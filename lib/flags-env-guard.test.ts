// 스위치 키는 flag() · flagEnv() · people() 로만 읽는다 — lib/flags*.ts 밖에서 process.env 로 직접 읽으면 실패한다.
// 까닭: 운영 값은 Global Config 에 있고 환경변수에는 없을 수 있다. 직접 읽으면 Global Config 값이 먹지 않는다
// (2026-12-15 — collectAfterPost 가 process.env.OMNIS_COLLECT 만 봐서 12/4 부터 글마다 처리가 한 번도 돌지 않았다).
// 기준: lib/flags.ts 머리 「값을 두는 곳」
import { test } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { FLAG_DEFS, PEOPLE_DEFS } from "./flags-rules"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const DIRS = ["app", "lib", "components", "scripts"]
const ALLOWED = new Set(["lib/flags.ts", "lib/flags-rules.ts"])

/** 스위치 키 + 사람 대상이 저장값 없을 때 읽는 환경변수 이름 */
const KEYS = [...FLAG_DEFS.map((d) => d.key), ...PEOPLE_DEFS.flatMap((d) => (d.env ? [d.env] : []))]

function files(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...files(p))
    else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

/** 주석을 걷어낸 코드 — 설명에 키 이름을 적는 것은 괜찮다 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1")

function scan() {
  const direct: string[] = []
  const defaulted: string[] = []
  for (const d of DIRS) {
    for (const f of files(join(ROOT, d))) {
      const rel = relative(ROOT, f)
      if (ALLOWED.has(rel)) continue
      const src = code(readFileSync(f, "utf8"))
      for (const k of KEYS) {
        // process.env.KEY · process.env["KEY"]
        if (new RegExp(`process\\.env(\\.${k}\\b|\\[\\s*["'\`]${k}["'\`]\\s*\\])`).test(src)) direct.push(`${rel} — ${k}`)
      }
      // 스위치 키를 다루는 파서가 env 기본값으로 process.env 를 받으면, 인자 없이 부른 곳이 Global Config 를 건너뛴다
      const mentions = KEYS.filter((k) => new RegExp(`\\b${k}\\b`).test(src))
      if (mentions.length && /=\s*process\.env\s*[),;]/.test(src)) defaulted.push(`${rel} — ${mentions.join(", ")}`)
    }
  }
  return { direct, defaulted }
}

test("스위치 키를 lib/flags*.ts 밖에서 process.env 로 직접 읽지 않는다", () => {
  assert.ok(KEYS.includes("OMNIS_COLLECT") && KEYS.includes("MAIL_ALLOW_USER_IDS"))
  assert.deepEqual(scan().direct, [], "flag(키) 또는 flagEnv() 로 읽을 것")
})

test("스위치 키를 읽는 파서가 env 기본값으로 process.env 를 받지 않는다", () => {
  assert.deepEqual(scan().defaulted, [], "env 인자를 필수로 두고 flagEnv() 를 넘길 것")
})

test("거부: 걸러내는 규칙이 실제로 잡는다", () => {
  const re = (k: string) => new RegExp(`process\\.env(\\.${k}\\b|\\[\\s*["'\`]${k}["'\`]\\s*\\])`)
  assert.ok(re("OMNIS_COLLECT").test(code("if (process.env.OMNIS_COLLECT === 'dry') run()")))
  assert.ok(re("MAIL_ALLOW_USER_IDS").test(code(`const v = process.env["MAIL_ALLOW_USER_IDS"]`)))
  assert.ok(!re("OMNIS_COLLECT").test(code("// process.env.OMNIS_COLLECT 는 보지 않는다")))
  assert.ok(!re("OMNIS_COLLECT").test("process.env.OMNIS_COLLECT_RELATE_X"))
  assert.ok(/=\s*process\.env\s*[),;]/.test("function f(env: E = process.env) {"))
})
