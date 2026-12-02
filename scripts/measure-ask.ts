// 질문하기(/api/omnis/ask) 측정 — 시험 계정 「옴니스 시험」 의 MCP 토큰으로 묻고, 답의 meta(도구 고르기 · 시간 · 토큰)를 표로 낸다.
// 원 비용은 관리 화면 AI 사용량의 「시험 계정」 칸에서 본다(AiUsage).
// 사람 계정의 하루 한도 · 기록을 쓰지 않는다(lib/test-accounts.ts). 토큰은 키체인에서 읽는다(scripts/create-test-account.ts 가 넣는다).
//
//   pnpm tsx scripts/measure-ask.ts "질문 하나" "질문 둘"
//   pnpm tsx scripts/measure-ask.ts --file questions.txt [--base https://omnis.haddscience.com] [--repeat 2] [--json out.json]
//   --keychain-account <DB 호스트>   키체인 항목이 여럿일 때 고른다(없으면 서비스 omnis-test-mcp 의 첫 항목)
//
// 토큰 원문은 찍지 않는다. 질문마다 실제 AI 비용이 든다(시험 계정 하루 한도 OMNIS_TEST_ACCOUNT_DAILY_KRW).
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"

const KEYCHAIN_SERVICE = "omnis-test-mcp"

const argv = process.argv.slice(2)
const opt = (k: string) => {
  const i = argv.indexOf(k)
  return i >= 0 ? argv[i + 1] : undefined
}
const flags = new Set(["--file", "--base", "--repeat", "--json", "--keychain-account"])
const positional = argv.filter((a, i) => !flags.has(a) && !flags.has(argv[i - 1] ?? ""))

interface Meta {
  tools?: { selection: string; offered: number; fallback?: string; ms: { total: number; embed?: number; load?: number; loadFrom?: string; rank?: number } }
  model: string
  calls: number
  usage?: { promptTokens: number; candidateTokens: number; thinkingTokens: number; cachedTokens: number }
  ms: { total: number; llm: number; tools: number }
  trace: { tool: string; ms: number }[]
  wrappedUp?: { cause: string }
}

function token(): string {
  const account = opt("--keychain-account")
  try {
    return execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, ...(account ? ["-a", account] : []), "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  } catch {
    throw new Error(`키체인에 ${KEYCHAIN_SERVICE} 토큰이 없다 — scripts/create-test-account.ts --apply --issue-token 으로 넣는다`)
  }
}

const n = (x: number | undefined, d = 0) => (x === undefined ? "—" : x.toLocaleString("ko-KR", { maximumFractionDigits: d }))
const cell = (s: string) => s.replace(/\|/g, "｜").replace(/\s+/g, " ")

async function main() {
  const base = (opt("--base") ?? "https://omnis.haddscience.com").replace(/\/$/, "")
  const file = opt("--file")
  const questions = [...(file ? readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : []), ...positional]
  if (questions.length === 0) throw new Error("질문이 없다 — 인자나 --file 로 준다")
  const repeat = Math.max(1, Number(opt("--repeat") ?? 1))
  const auth = `Bearer ${token()}`

  const rows: { q: string; status: number; meta: Meta | null; error?: string; wallMs: number }[] = []
  for (const q of questions) {
    for (let r = 0; r < repeat; r++) {
      const t0 = performance.now()
      const res = await fetch(`${base}/api/omnis/ask`, { method: "POST", headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify({ question: q }) })
      const body = (await res.json().catch(() => ({}))) as { meta?: Meta; error?: string }
      rows.push({ q, status: res.status, meta: body.meta ?? null, error: body.error, wallMs: Math.round(performance.now() - t0) })
      process.stderr.write(`${rows.length}/${questions.length * repeat} ${res.status}\n`)
    }
  }

  console.log(`| # | 질문 | HTTP | 도구 고르기 | 실은 도구 | 고르기 ms(total · embed · load · rank) | 호출 | 쓴 도구 | 전체 ms | 토큰(입력 · 출력 · 생각) |`)
  console.log(`|---|---|---|---|---|---|---|---|---|---|`)
  rows.forEach((r, i) => {
    const m = r.meta
    const t = m?.tools
    const used = m ? [...new Set(m.trace.map((x) => x.tool))].join(", ") : ""
    console.log(
      `| ${i + 1} | ${cell(r.q.slice(0, 40))} | ${r.status}${r.error ? ` ${cell(r.error.slice(0, 40))}` : ""} | ${t ? `${t.selection}${t.fallback ? `(${t.fallback})` : ""}` : "—"} | ${n(t?.offered)} | ${t ? `${n(t.ms.total)} · ${n(t.ms.embed)} · ${n(t.ms.load)}${t.ms.loadFrom ? `(${t.ms.loadFrom})` : ""} · ${n(t.ms.rank)}` : "—"} | ${n(m?.calls)} | ${cell(used) || "—"} | ${n(m?.ms.total ?? r.wallMs)} | ${m?.usage ? `${n(m.usage.promptTokens)} · ${n(m.usage.candidateTokens)} · ${n(m.usage.thinkingTokens)}` : "—"} |`
    )
  })
  const out = opt("--json")
  if (out) writeFileSync(out, JSON.stringify(rows, null, 2), { mode: 0o600 })
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exitCode = 1
})
