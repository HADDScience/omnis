// 옴니스 코어 P10 장부 확인 — 로컬 스냅숏 복제본에서 장부 네 유형(stock_move · tax_invoice · payment · ip_progress)을
// 실제 DB 로 읽고(ip.progress_entries 는 Prisma 밖이라 SQL 길), 트리거 → 소비기 → 값 이력까지 한 바퀴 돈다.
//
//   DATABASE_URL=postgresql://…@localhost:5433/<스냅숏 복제본> npx tsx scripts/verify-ledger-types.ts
//
// - localhost DB 에서만 돈다. objects:sync -- --apply · 마이그레이션 20261209100000_object_change_ledger 가 먼저다.
// - 고친 값은 끝에 원래대로 돌리고, 이 확인이 남긴 값 이력 · 색인 조각 · outbox 줄은 지운다.
import { prisma } from "@/lib/db"
import { runTool, type Caller } from "@/lib/omnis-mcp"
import { getIpAccess, setTurnAndDue } from "@/lib/ip-data"

const url = process.env.DATABASE_URL ?? ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("localhost DB 에서만 돈다")
  process.exit(1)
}

let failed = 0
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✔" : "✖"} ${what}`)
  if (!ok) failed++
}
const text = (r: { text: string } | { error: string } | Record<string, unknown>) => ("text" in r ? String(r.text) : "error" in r ? String(r.error) : "")

async function main() {
  const actives = await prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } })
  const withIp = await Promise.all(actives.map(async (u) => ({ ...u, ip: await getIpAccess(u.id) })))
  const ipUser = withIp.find((u) => u.ip)
  // 지금은 재직자 모두가 지식재산권 구성원이다(getIpAccess) — 비구성원은 같은 사람을 ip: null 로 부른다(MCP 가 비구성원에게 주는 caller 모양)
  const plain = withIp.find((u) => !u.ip) ?? withIp.find((u) => u.role !== "ADMIN") ?? ipUser
  if (!ipUser || !plain) throw new Error("재직 구성원 계정이 있어야 한다")
  const ipCaller: Caller = { userId: ipUser.id, name: ipUser.name, role: ipUser.role === "ADMIN" ? "ADMIN" : "MEMBER", ip: ipUser.ip, intern: null }
  const plainCaller: Caller = { userId: plain.id, name: plain.name, role: "MEMBER", ip: null, intern: null }
  const LEDGER = ["stock_move", "tax_invoice", "payment", "ip_progress"]

  // ─── 읽기 — 목록 · 한 건, 걸린 시간 ───
  for (const type of LEDGER) {
    const t0 = performance.now()
    const list = text(await runTool("list_objects", { type, limit: 50 }, ipCaller))
    const ms = performance.now() - t0
    const first = /\[([0-9a-f-]{36})\]/.exec(list)?.[1]
    const lines = list.split("\n").filter((l) => l.startsWith("- [")).length
    const got = first ? text(await runTool("get_object", { type, id: first, include: ["history", "evidence"] }, ipCaller)) : ""
    check(lines > 0 && got.split("\n").length > 1, `${type}: list_objects ${lines}줄 ${ms.toFixed(0)}ms · get_object ${got.split("\n").length}줄`)
  }

  // ─── 거를 수 있는 칸 × 연산, 정렬 칸 × 방향 — DB 가 거절하는 조합이 없어야 한다(ip 는 SQL 길) ───
  const { OBJECT_TYPES, OPTION_SET_MAP } = await import("@/lib/objects/index")
  const { FILTER_OPS } = await import("@/lib/objects/read")
  const sample: Record<string, string> = { text: "가", longtext: "가", date: "2025-01-01", datetime: "2025-01-01", number: "1", money_krw: "1", ref: "x" }
  let combos = 0
  const bad: string[] = []
  for (const def of OBJECT_TYPES.filter((t) => LEDGER.includes(t.key))) {
    for (const f of def.fields.filter((x) => x.filterable))
      for (const op of FILTER_OPS) {
        const opt = f.optionSetKey ? OPTION_SET_MAP.get(f.optionSetKey)!.options : []
        const value = op === "is_empty" ? "true" : f.optionSetKey ? (op === "in" ? opt.slice(0, 2).map((o) => o.key).join(",") : opt[0].key) : sample[f.dataType]
        const r = await runTool("list_objects", { type: def.key, filters: [{ field: f.key, op, value }] }, ipCaller).catch((e: Error) => ({ error: `던짐: ${e.message.slice(-200)}` }))
        combos++
        if ("error" in r && !/쓸 수 없습니다/.test(String(r.error))) bad.push(`${def.key}.${f.key} ${op}: ${String(r.error).slice(0, 160)}`)
      }
    for (const f of def.fields.filter((x) => x.sortable))
      for (const sort of [f.key, `-${f.key}`]) {
        const r = await runTool("list_objects", { type: def.key, sort, limit: 3 }, ipCaller).catch((e: Error) => ({ error: `던짐: ${e.message.slice(-200)}` }))
        combos++
        if ("error" in r) bad.push(`${def.key} sort ${sort}: ${String(r.error).slice(0, 160)}`)
      }
  }
  check(!bad.length, `장부 거르기 · 정렬 조합 ${combos}개 — 거절 ${bad.length}${bad.length ? `\n  ${bad.join("\n  ")}` : ""}`)

  // ─── SQL 길의 거르기가 직접 센 것과 같다 ───
  const [{ us }] = await prisma.$queryRaw<{ us: number }[]>`SELECT count(*)::int AS us FROM ip.progress_entries WHERE next_turn = 'us'`
  const usList = text(await runTool("list_objects", { type: "ip_progress", filters: [{ field: "next_turn", op: "eq", value: "us" }], limit: 50 }, ipCaller))
  const usLines = usList.split("\n").filter((l) => l.startsWith("- [")).length
  check(usLines === Math.min(us, 50), `ip_progress next_turn = us: 목록 ${usLines}줄 · 직접 센 것 ${us}`)

  // ─── 음성 권한 — 비구성원은 ip_progress 를 없는 유형과 같은 말로 듣는다 ───
  const describe = text(await runTool("describe_type", {}, plainCaller))
  check(!describe.includes("ip_progress") && describe.includes("stock_move"), "비구성원 describe_type — ip_progress 없음 · 장부 셋은 있음")
  const a = text(await runTool("list_objects", { type: "ip_progress" }, plainCaller))
  const b = text(await runTool("list_objects", { type: "no_such_type" }, plainCaller))
  check(a.replace("ip_progress", "?") === b.replace("no_such_type", "?"), "비구성원 list_objects ip_progress = 없는 유형과 같은 말")

  // ─── 트리거 → 소비기 → 값 이력(화면 함수 setTurnAndDue 로 고친다) ───
  const { processObjectChanges } = await import("@/lib/objects/consumer")
  const fake = async (texts: string[]) => texts.map(() => Array.from({ length: 768 }, () => 0.001))
  await processObjectChanges({ embed: fake })
  const [row] = await prisma.$queryRaw<{ id: string; next_turn: "us" | "firm" | "none"; due_on: string | null }[]>`
    SELECT id::text AS id, next_turn, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM ip.progress_entries ORDER BY occurred_on DESC LIMIT 1`
  const flipped = row.next_turn === "us" ? "firm" : "us"
  // 시각은 DB 시계(CURRENT_TIMESTAMP)라 앱 시계와 견주지 않는다 — outbox 는 id, 값 이력은 changeId 로 고른다
  const before = (await prisma.objectChange.aggregate({ _max: { id: true } }))._max.id ?? BigInt(0)
  try {
    await setTurnAndDue(ipCaller.userId, row.id, flipped, row.due_on)
    const ch = await prisma.objectChange.findFirst({ where: { tableName: "ip.progress_entries", rowId: row.id, id: { gt: before } } })
    check(!!ch && ch.changedCols.includes("next_turn"), `트리거 — ip.progress_entries 변경 한 줄(${ch?.changedCols.join(",")})`)
    const res = await processObjectChanges({ embed: fake })
    const rev = await prisma.objectRevision.findFirst({ where: { typeKey: "ip_progress", objectId: row.id, fieldKey: "next_turn", changeId: ch?.id ?? BigInt(-1) } })
    check(res.failed === 0 && !!rev && rev.value === flipped && rev.prevValue === row.next_turn, `소비기 — 값 이력 next_turn ${row.next_turn} → ${flipped} · 실패 ${res.failed}`)
    const chunk = await prisma.embeddingChunk.findFirst({ where: { source: "OBJECT", sourceId: `ip_progress:${row.id}` }, select: { visibility: true, typeKey: true } })
    check(chunk?.typeKey === "ip_progress" && chunk.visibility.join() === "group:ip", `색인 조각 — 공개 범위 ${chunk?.visibility.join()}`)
  } finally {
    await setTurnAndDue(ipCaller.userId, row.id, row.next_turn, row.due_on)
    await processObjectChanges({ embed: fake })
    await prisma.objectRevision.deleteMany({ where: { typeKey: "ip_progress", objectId: row.id, changeId: { gt: before } } })
  }
  console.log(failed ? `✖ ${failed}개 실패` : "모두 통과")
  process.exitCode = failed ? 1 : 0
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
