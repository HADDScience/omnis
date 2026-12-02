/**
 * 질문 경로 도구 선택 회귀 시험(옴니스 코어 P6, 계획 §7-5) — 첫 도구 선택이 맞는지를 조건마다 잰다.
 *
 *   GEMINI_API_KEY=… pnpm exec tsx scripts/eval-tools.mts --questions <질문 파일> --out <결과 폴더> \
 *     --conditions core_search_dedicated,core_search [--reps 1] [--budget 3] [--estimate]
 *
 * - 질문 세트는 저장소에 넣지 않는다(공개 저장소 — 실제 질문에 회사 일이 드러난다). 파일 경로를 받는다.
 *   모양: [{ id, src: "real" | "made", q, gold, allow: [도구 이름…], pair? }]
 * - 질문 경로와 같은 요청을 만든다: 시스템 프롬프트(routeSystemPrompt) · 도구 선언(routeToolDeclarations) · 핵심(레지스트리 askTier) ·
 *   고르기(pickRouteTools · rankTools) · 스키마 변환(geminiSchema) · 모델 · 생성 설정(runGeminiToolLoop 와 같음).
 * - 첫 응답의 함수 호출만 기록하고 도구는 실행하지 않는다. DB 를 쓰지 않고 recordGeminiUsage 를 거치지 않는다(운영 사용량에 섞이지 않는다).
 *   도구 · 질문 임베딩도 REST 로 직접 부른다. 키는 출력 · 파일에 쓰지 않는다.
 * - --budget(달러)을 넘을 것 같으면 시작하지 않고, 도는 중에 넘으면 멈춘다. 단가: lib/ai-pricing.ts.
 *
 * 조건
 *   all                    질문 경로 도구 전부(ASK_TOOL_SELECTION=all)
 *   all_dedicated          all 에서 옴니스 코어 일반 읽기 셋(describe_type · list_objects · get_object)을 뺀 것
 *   core_search            핵심 + 검색 상위 N(ASK_TOOL_SELECTION=core_search)
 *   core_search_dedicated  core_search 에서 일반 읽기 셋을 뺀 것(핵심 · 검색 후보 모두에서)
 *
 * 판정
 *   첫 도구 = gold          first_gold
 *   첫 도구 ∈ allow         first_allow — 일반 읽기가 같은 일을 하면 허용으로 센다: gold 가 전용 목록 도구(GENERIC_EQUIV)인데
 *                           첫 호출이 같은 유형의 list_objects · get_object 거나 describe_type 이면 허용
 *   정답 후보 포함          allow 중 하나라도 실린 비율(검색 품질)
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { OMNIS_TOOLS } from "../lib/omnis-mcp"
import { routeSystemPrompt, routeToolDeclarations } from "../lib/omnis-ask"
import { geminiSchema } from "../lib/ai"
import { MODEL_PRICES } from "../lib/ai-pricing"
import { coreSet, pickRouteTools, rankTools, SEARCH_TOP_N, toolText } from "../lib/ask-tools"
import { seoulDayLabel } from "../lib/calendar/time"

type Q = { id: string; src: string; q: string; gold: string; allow: string[]; pair?: string }
type Decl = { name: string; description: string; parameters?: Record<string, unknown> }
type Cond = "all" | "all_dedicated" | "core_search" | "core_search_dedicated"
const CONDS: Cond[] = ["all", "all_dedicated", "core_search", "core_search_dedicated"]

const GENERIC = new Set(["describe_type", "list_objects", "get_object"])
/** 전용 목록 도구 → 같은 일을 하는 옴니스 코어 유형 */
export const GENERIC_EQUIV: Record<string, string> = { list_company_records: "record", list_grant_decisions: "grant_decision", find_org: "org" }

const arg = (k: string, d?: string) => {
  const i = process.argv.indexOf(`--${k}`)
  return i > 0 ? process.argv[i + 1] : d
}
const QFILE = arg("questions")
const OUT = resolve(arg("out") ?? ".")
const conds = (arg("conditions") ?? "core_search_dedicated,core_search").split(",") as Cond[]
const REPS = Number(arg("reps", "1"))
const BUDGET = Number(arg("budget", "3"))
const ESTIMATE = process.argv.includes("--estimate")
const MODEL = process.env.OMNIS_ASK_MODEL ?? "gemini-3.8-flash"
const KEY = process.env.GEMINI_API_KEY
if (!QFILE || !KEY || conds.some((c) => !CONDS.includes(c))) {
  console.error("--questions <파일> · GEMINI_API_KEY · --conditions(" + CONDS.join(",") + ") 가 필요하다")
  process.exit(1)
}
const price = MODEL_PRICES[`google:${MODEL}`]
if (!price) throw new Error(`단가 없음: ${MODEL}`)
const usd = (prompt: number, out: number) => (prompt * price.input + out * price.output) / 1e6

const questions: Q[] = JSON.parse(readFileSync(QFILE, "utf8"))
mkdirSync(OUT, { recursive: true })
const API = "https://generativelanguage.googleapis.com/v1beta/models"

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Gemini REST 응답(모양을 다 적지 않는다)
type Json = any
async function post(url: string, payload: unknown): Promise<{ status: number; json: Json; ms: number }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const t0 = performance.now()
    const res = await fetch(`${url}?key=${KEY}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(60_000) })
    const ms = performance.now() - t0
    if (res.ok) return { status: 200, json: await res.json(), ms }
    const text = await res.text()
    if ([429, 500, 503].includes(res.status) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
      continue
    }
    return { status: res.status, json: { error: text.slice(0, 300) }, ms }
  }
  throw new Error("unreachable")
}

async function embed(texts: string[], taskType: string): Promise<number[][]> {
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += 90) {
    const r = await post(`${API}/gemini-embedding-001:batchEmbedContents`, {
      requests: texts.slice(i, i + 90).map((t) => ({ model: "models/gemini-embedding-001", content: { parts: [{ text: t }] }, taskType, outputDimensionality: 768 })),
    })
    if (r.status !== 200) throw new Error(`임베딩 ${r.status} ${JSON.stringify(r.json).slice(0, 200)}`)
    out.push(...r.json.embeddings.map((e: { values: number[] }) => e.values))
  }
  return out
}

const ALL = routeToolDeclarations(OMNIS_TOOLS) as Decl[]
const DEDICATED = ALL.filter((t) => !GENERIC.has(t.name))
const CORE = coreSet()
const CORE_DEDICATED = new Set([...CORE].filter((n) => !GENERIC.has(n)))
const SYSTEM = routeSystemPrompt(`${seoulDayLabel(new Date())} · 시간대 Asia/Seoul`, "정우창", false)
const generationConfig = { temperature: 0.2, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: "LOW" } }

// 순위는 한 번 만들어 둔다(도구 · 질문 임베딩 — 운영과 같은 글 · 같은 task type)
const rankFile = join(OUT, "rankings.json")
let rank: Record<string, string[]>
if (existsSync(rankFile) && JSON.parse(readFileSync(rankFile, "utf8")).toolHash === ALL.map(toolText).join("\n").length + ":" + ALL.length) {
  rank = JSON.parse(readFileSync(rankFile, "utf8")).rank
} else {
  const tv = await embed(ALL.map(toolText), "RETRIEVAL_DOCUMENT")
  const qv = await embed(questions.map((q) => q.q), "RETRIEVAL_QUERY")
  const vectors = new Map(ALL.map((t, i) => [t.name, tv[i]]))
  rank = Object.fromEntries(questions.map((q, i) => [q.id, rankTools(qv[i], vectors, ALL.map((t) => t.name))]))
  writeFileSync(rankFile, JSON.stringify({ toolHash: ALL.map(toolText).join("\n").length + ":" + ALL.length, rank }))
}

function toolsFor(cond: Cond, q: Q): Decl[] {
  switch (cond) {
    case "all":
      return ALL
    case "all_dedicated":
      return DEDICATED
    case "core_search":
      return pickRouteTools(ALL, CORE, rank[q.id], SEARCH_TOP_N)
    case "core_search_dedicated":
      return pickRouteTools(DEDICATED, CORE_DEDICATED, rank[q.id].filter((n) => !GENERIC.has(n)), SEARCH_TOP_N)
  }
}

const body = (q: string, tools: Decl[]) => ({
  systemInstruction: { parts: [{ text: SYSTEM }] },
  contents: [{ role: "user", parts: [{ text: q }] }],
  tools: [{ functionDeclarations: tools.map((t) => (t.parameters ? { ...t, parameters: geminiSchema(t.parameters) } : t)) }],
  toolConfig: { functionCallingConfig: { mode: "AUTO" } },
  generationConfig,
})

/** 첫 호출이 허용인가 — allow 또는 같은 유형의 일반 읽기 */
export function allowed(q: Q, name: string | null, args: Record<string, unknown> | undefined): boolean {
  if (!name) return false
  if (q.allow.includes(name)) return true
  const type = GENERIC_EQUIV[q.gold] ?? q.allow.map((a) => GENERIC_EQUIV[a]).find(Boolean)
  if (!type) return false
  if (name === "describe_type") return true
  return (name === "list_objects" || name === "get_object") && args?.type === type
}

// ─── 예상 비용(countTokens 는 과금되지 않는다) ───
const est: Record<string, number> = {}
for (const c of conds) {
  const sample = [questions[0], questions[Math.floor(questions.length / 2)], questions[questions.length - 1]]
  const counts: number[] = []
  for (const q of sample) {
    const r = await post(`${API}/${MODEL}:countTokens`, { generateContentRequest: { model: `models/${MODEL}`, ...body(q.q, toolsFor(c, q)) } })
    counts.push(r.json.totalTokens ?? 0)
  }
  const avg = counts.reduce((a, b) => a + b, 0) / counts.length
  est[c] = usd(avg * questions.length * REPS, 120 * questions.length * REPS)
  console.log(`${c}: 도구 ${toolsFor(c, sample[0]).length}개 · 첫 호출 입력 약 ${Math.round(avg)}토큰 · 예상 $${est[c].toFixed(2)}`)
}
const total = Object.values(est).reduce((a, b) => a + b, 0)
console.log(`예상 합계 $${total.toFixed(2)} / 상한 $${BUDGET}`)
if (ESTIMATE) process.exit(0)
if (total > BUDGET) {
  console.error("예상 비용이 상한을 넘는다 — 시작하지 않는다")
  process.exit(2)
}

// ─── 실행(이어 돌리기: 이미 있는 줄은 건너뛴다) ───
const file = join(OUT, "results.jsonl")
const done = new Set(existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => { const j = JSON.parse(l); return `${j.cond}|${j.rep}|${j.id}` }) : [])
let spent = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).reduce((a, l) => a + (JSON.parse(l).usd ?? 0), 0) : 0
const jobs: { cond: Cond; rep: number; q: Q }[] = []
for (let rep = 1; rep <= REPS; rep++) for (const cond of conds) for (const q of questions) if (!done.has(`${cond}|${rep}|${q.id}`)) jobs.push({ cond, rep, q })
console.log(`할 일 ${jobs.length} · 지금까지 $${spent.toFixed(3)}`)
let i = 0, stopped = false
async function worker() {
  while (i < jobs.length && !stopped) {
    const { cond, rep, q } = jobs[i++]
    if (spent > BUDGET) {
      stopped = true
      break
    }
    const tools = toolsFor(cond, q)
    const r = await post(`${API}/${MODEL}:generateContent`, body(q.q, tools))
    const parts = r.json.candidates?.[0]?.content?.parts ?? []
    const calls = parts.filter((p: Json) => p.functionCall).map((p: Json) => ({ name: p.functionCall.name as string, args: p.functionCall.args as Record<string, unknown> }))
    const u = r.json.usageMetadata ?? {}
    const cost = usd(u.promptTokenCount ?? 0, (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0))
    spent += cost
    appendFileSync(file, JSON.stringify({
      cond, rep, id: q.id, src: q.src, pair: q.pair ?? "-", offered: tools.length,
      goldOffered: tools.some((t) => t.name === q.gold), allowOffered: tools.some((t) => q.allow.includes(t.name) || (GENERIC_EQUIV[q.gold] && GENERIC.has(t.name))),
      status: r.status, first: calls[0]?.name ?? null, firstArgs: calls[0]?.args ?? null, calls: calls.map((c: { name: string }) => c.name),
      firstGold: calls[0]?.name === q.gold, firstAllow: allowed(q, calls[0]?.name ?? null, calls[0]?.args),
      prompt: u.promptTokenCount ?? 0, out: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), usd: cost, ms: Math.round(r.ms),
      err: r.status === 200 ? undefined : r.json.error,
    }) + "\n")
  }
}
await Promise.all([worker(), worker(), worker(), worker()])
if (stopped) console.error(`상한 $${BUDGET} 에 닿아 멈췄다 — 지금까지 $${spent.toFixed(3)}`)

// ─── 표 ───
const rows = readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : "-")
const lines = ["| 조건 | n | 실은 도구(평균) | 정답 후보 포함 | 첫 도구 = gold | 허용률 | 실제 질문 허용률 | 첫 호출 입력(평균) | 비용 |", "|---|---|---|---|---|---|---|---|---|"]
for (const c of CONDS) {
  const rs = rows.filter((r) => r.cond === c && r.status === 200)
  if (!rs.length) continue
  const real = rs.filter((r) => r.src === "real")
  const avg = (k: string) => Math.round(rs.reduce((a, r) => a + r[k], 0) / rs.length)
  lines.push(`| ${c} | ${rs.length} | ${avg("offered")} | ${pct(rs.filter((r) => r.allowOffered).length, rs.length)}% | ${pct(rs.filter((r) => r.firstGold).length, rs.length)}% | ${pct(rs.filter((r) => r.firstAllow).length, rs.length)}% | ${pct(real.filter((r) => r.firstAllow).length, real.length)}% (${real.filter((r) => r.firstAllow).length}/${real.length}) | ${avg("prompt")} | $${rs.reduce((a, r) => a + r.usd, 0).toFixed(3)} |`)
}
const table = lines.join("\n")
writeFileSync(join(OUT, "summary.md"), table + "\n")
console.log(table)
console.log(`합계 $${rows.reduce((a, r) => a + (r.usd ?? 0), 0).toFixed(3)} · 오류 ${rows.filter((r) => r.status !== 200).length}`)
