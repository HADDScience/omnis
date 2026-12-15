// 글 분류 새 흐름 건식 — 운영 글을 읽기 전용 연결로 읽어 routeMessage 를 write=false 로 돌린다. 아무것도 쓰지 않는다.
//
//   AI_GATEWAY_API_KEY=… npx tsx scripts/route-dry.ts [--n 40] [--since 2026-12-15] [--state off|line|open|both] [--split on|off] [--ids a,b]
//
// 연결은 default_transaction_read_only=on — 사용량 기록 같은 쓰기는 DB 가 거절하고(기록 실패 로그만 남는다) 판정은 그대로 나온다.
// 찍는 것은 건수 · 비율 · 비용 · 글 id 뿐이다(본문 · 업무 이름 없음).
import "dotenv/config"
import { existsSync, readFileSync, writeFileSync } from "fs"

const args = process.argv.slice(2)
const arg = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined }
const envFile = ".env.production.local"
if (!existsSync(envFile)) throw new Error(`${envFile} 없음 — vercel env pull`)
const prodEnv = Object.fromEntries(
  readFileSync(envFile, "utf-8").split("\n").filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")] }),
)
const url = prodEnv.POSTGRES_URL_NON_POOLING ?? prodEnv.DATABASE_URL_UNPOOLED
if (!url?.includes("neon.tech")) throw new Error("프로덕션 DB 주소가 아니다")
process.env.DATABASE_URL = `${url}${url.includes("?") ? "&" : "?"}options=${encodeURIComponent("-c default_transaction_read_only=on")}`
if (!process.env.AI_GATEWAY_API_KEY) throw new Error("AI_GATEWAY_API_KEY 가 없다")

const { prisma } = await import("../lib/db")
const { routeMessage } = await import("../lib/objects/classify/route")

const n = Number(arg("--n") ?? 40)
const since = new Date(`${arg("--since") ?? "2026-12-15"}T00:00:00+09:00`)
const env = { OMNIS_ROUTE: "dry", OMNIS_ROUTE_SPLIT: arg("--split") ?? "on", OMNIS_ROUTE_STATE: arg("--state") ?? "off", OMNIS_CLASSIFY_SOURCES: "company" }

async function main() {
  const [{ ro }] = await prisma.$queryRawUnsafe<{ ro: string }[]>("SELECT current_setting('transaction_read_only') AS ro")
  if (ro !== "on") throw new Error("읽기 전용 연결이 아니다 — 멈춘다")
  const ids = arg("--ids")?.split(",") ??
    (await prisma.chatMessage.findMany({
      where: { room: { kind: "COMPANY" }, createdAt: { gte: since }, kind: "NORMAL", deletedAt: null },
      orderBy: { createdAt: "asc" },
      take: n,
      select: { id: true, content: true },
    })).filter((m) => !m.content.startsWith("__")).map((m) => m.id) // Prisma startsWith 는 LIKE 라 「_」 가 와일드카드다
  const cur = new Map((await prisma.chatMessage.findMany({ where: { id: { in: ids } }, select: { id: true, taskId: true } })).map((m) => [m.id, m.taskId]))
  const rows = []
  for (const id of ids) {
    const out = await routeMessage(id, { env, write: false, skipBudget: true, routePeople: { ids: [], all: false } }).catch((err) => ({ runId: null, skipped: `오류: ${err instanceof Error ? err.message.slice(0, 80) : err}` }))
    rows.push({ id, current: cur.get(id) ?? null, ...out })
  }
  const done = rows.filter((r) => !r.skipped) as (typeof rows[number] & { pieces: NonNullable<Awaited<ReturnType<typeof routeMessage>>["pieces"]>; split: { called: boolean; verbatim: boolean; covers: boolean }; costKrw: { jev: number; gemini: number }; ms: number })[]
  const pieces = done.flatMap((r) => r.pieces.map((p) => ({ ...p, msg: r.id, current: r.current })))
  const count = <T,>(xs: T[], f: (x: T) => string) => xs.reduce<Record<string, number>>((a, x) => ((a[f(x)] = (a[f(x)] ?? 0) + 1), a), {})
  const tasks = pieces.filter((p) => p.task)
  const withCur = tasks.filter((p) => p.current)
  const ms = done.map((r) => r.ms).sort((a, b) => a - b)
  const summary = {
    at: new Date().toISOString(),
    env,
    messages: ids.length,
    skipped: count(rows.filter((r) => r.skipped), (r) => r.skipped!),
    routed: done.length,
    split: { called: done.filter((r) => r.split.called).length, verbatim: done.filter((r) => r.split.called && r.split.verbatim).length, covers: done.filter((r) => r.split.called && r.split.covers).length, multi: done.filter((r) => r.pieces.filter((p) => p.from === "body").length > 1).length },
    pieces: pieces.length,
    classes: count(pieces, (p) => p.class),
    errors: count(pieces.filter((p) => p.error), (p) => p.error!),
    taskActions: count(tasks, (p) => p.task!.action),
    pickedVsCurrent: { withCurrent: withCur.length, same: withCur.filter((p) => p.task!.taskId === p.current).length, currentInCandidates: withCur.filter((p) => p.task!.candidates.some((c) => c.taskId === p.current)).length },
    linkAtThreshold: { n: tasks.filter((p) => p.task!.action === "link").length, sameAsCurrent: tasks.filter((p) => p.task!.action === "link" && p.current && p.task!.taskId === p.current).length, current: tasks.filter((p) => p.task!.action === "link" && p.current).length },
    kinds: count(pieces.filter((p) => p.kind), (p) => p.kind!.choice ?? "?"),
    costKrw: { jev: round(done.reduce((s, r) => s + r.costKrw.jev, 0)), gemini: round(done.reduce((s, r) => s + r.costKrw.gemini, 0)) },
    perMessageKrw: done.length ? round(done.reduce((s, r) => s + r.costKrw.jev + r.costKrw.gemini, 0) / done.length) : 0,
    ms: { p50: ms[Math.floor(ms.length / 2)] ?? null, p90: ms[Math.floor(ms.length * 0.9)] ?? null },
  }
  console.log(JSON.stringify(summary, null, 1))
  const out = arg("--out")
  if (out) writeFileSync(out, JSON.stringify({ summary, rows }, null, 1), { mode: 0o600 })
}
const round = (x: number) => Math.round(x * 1000) / 1000

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
