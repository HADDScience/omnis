// 옴니스 코어 P5 확인 — 실제 DB 에서 MCP(runTool) · 앱 AI(runReadTool) 경로로 일반 읽기 도구를 부르고,
// 볼 수 없는 사람에게 행 · 조각 · 도구 결과가 새지 않는지 본다(음성 권한 시험의 DB 판). 단위 시험: lib/objects/read.test.ts
//
//   DATABASE_URL=postgresql://…@localhost:5433/<스냅숏 복제본> npx tsx scripts/verify-object-read.ts
//
// - localhost DB 에서만 돈다. 시험 행(고유 문자열 ZQ-P5-…)을 심고 finally 에서 지운다.
// - 보는 사람 셋: 방 R 참여자(관리자) · 방 R 비참여 일반 구성원(MEMBER) · 퇴사자(isActive=false 계정).
// - 등록 3유형(record · grant_decision · org)을 실제 행으로 읽어 걸린 시간도 적는다.
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import { runTool, type Caller } from "@/lib/omnis-mcp"
import { runReadTool } from "@/lib/agent/tools"
import { getIpAccess } from "@/lib/ip-data"

const url = process.env.DATABASE_URL ?? ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("localhost DB 에서만 돈다:", url.replace(/:[^:@/]+@/, ":***@"))
  process.exit(1)
}

const M = { int: "ZQ-P5-INT", note: "ZQ-P5-NOTE", pub: "ZQ-P5-PUB", hist: "ZQ-P5-HIST", evRoom: "ZQ-P5-EVROOM", evPub: "ZQ-P5-EVPUB" }
const marks = Object.values(M)
let failed = 0
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✔" : "✖"} ${what}`)
  if (!ok) failed++
}

async function main() {
  const room = await prisma.chatRoom.findFirst({ where: { kind: "GROUP", members: { some: { user: { isActive: true } } } }, select: { id: true, members: { select: { userId: true } } } })
  if (!room) throw new Error("단톡방이 없다")
  const inRoomIds = new Set(room.members.map((m) => m.userId))
  const actives = await prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true }, orderBy: { name: "asc" } })
  const insider = actives.find((u) => inRoomIds.has(u.id))
  const outsider = actives.find((u) => !inRoomIds.has(u.id))
  const retired = await prisma.user.findFirst({ where: { isActive: false }, select: { id: true, name: true } })
  if (!insider || !outsider || !retired) throw new Error("방 참여자 · 비참여자 · 퇴사자 계정이 모두 있어야 한다")
  const callers: { who: string; c: Caller; sees: string[] }[] = [
    { who: "방 참여자(관리자)", c: { userId: insider.id, name: insider.name, role: "ADMIN", ip: await getIpAccess(insider.id), intern: null }, sees: marks },
    { who: "방 비참여 일반 구성원(MEMBER)", c: { userId: outsider.id, name: outsider.name, role: "MEMBER", ip: await getIpAccess(outsider.id), intern: null }, sees: [M.int, M.note, M.pub, M.hist, M.evPub] },
    { who: "퇴사자", c: { userId: retired.id, name: retired.name, role: "MEMBER", ip: null, intern: null }, sees: [] },
  ]

  // ─── 심기 ───
  const intId = randomUUID(), pubId = randomUUID()
  await prisma.companyRecord.createMany({
    data: [
      { id: intId, kind: "AWARD", title: `대외비 시험 ${M.int}`, note: `메모 ${M.note}`, visibility: "INTERNAL", source: "verify-object-read", dedupeKey: `verify-object-read:${intId}`, startsOn: new Date("2030-01-02") },
      { id: pubId, kind: "AWARD", title: `공개 시험 ${M.pub}`, visibility: "PUBLIC", source: "verify-object-read", dedupeKey: `verify-object-read:${pubId}`, startsOn: new Date("2030-01-01") },
    ],
  })
  try {
    await prisma.objectRevision.create({ data: { typeKey: "record", objectId: pubId, fieldKey: "title", op: "update", value: `공개 시험 ${M.pub}`, prevValue: `지난 제목 ${M.hist}`, schemaVersion: 1, authorKind: "screen" } })
    await prisma.evidence.createMany({
      data: [
        { typeKey: "record", objectId: pubId, fieldKey: "title", sourceKind: "chat_message", sourceId: "verify-room", quote: `방 원문 ${M.evRoom}`, quoteHash: "x", visibility: [`room:${room.id}`] },
        { typeKey: "record", objectId: pubId, sourceKind: "chat_message", sourceId: "verify-company", quote: `전사 원문 ${M.evPub}`, quoteHash: "y", visibility: [] },
      ],
    })

    // ─── 음성 권한 — 두 경로(MCP runTool · 앱 AI runReadTool) ───
    const calls: [string, Record<string, unknown>][] = [
      ["describe_type", {}],
      ["describe_type", { type: "record" }],
      ["list_objects", { type: "record", filters: [{ field: "title", op: "contains", value: "ZQ-P5" }], fields: ["kind", "organizer"] }],
      ["list_objects", { type: "record", filters: [{ field: "starts_on", op: "gte", value: "2030-01-01" }] }],
      ["get_object", { type: "record", id: intId, include: ["history", "evidence", "links"] }],
      ["get_object", { type: "record", id: pubId, include: ["history", "evidence", "links"] }],
    ]
    for (const { who, c, sees } of callers)
      for (const path of ["MCP", "앱 AI"] as const) {
        const texts: string[] = []
        for (const [name, args] of calls) {
          if (path === "MCP") {
            const r = await runTool(name, args, c)
            texts.push("text" in r ? r.text : "error" in r ? r.error : "")
          } else texts.push((await runReadTool(name, args, c, [])).text)
        }
        const all = texts.join("\n")
        const leaked = marks.filter((m) => !sees.includes(m) && all.includes(m))
        const missing = sees.filter((m) => !all.includes(m))
        check(!leaked.length && !missing.length, `${path} · ${who} — 보임 ${sees.length}/${marks.length}${leaked.length ? ` · 샘: ${leaked.join(",")}` : ""}${missing.length ? ` · 안 보임: ${missing.join(",")}` : ""}`)
        if (who === "퇴사자") check(texts[0] === "볼 수 있는 유형이 없습니다." && texts.slice(1).every((t) => /유형이 없습니다/.test(t)), `${path} · 퇴사자는 유형도 못 본다`)
      }
    const hidden = await runTool("get_object", { type: "record", id: intId }, callers[2].c)
    const nothing = await runTool("get_object", { type: "record", id: randomUUID() }, callers[1].c)
    check("error" in nothing && /찾지 못했습니다/.test(nothing.error), "없는 id → 「찾지 못했습니다」")
    check("error" in hidden, "퇴사자의 get_object → 오류(내용 없음)")
    const ask = await import("@/lib/omnis-ask")
    check(!["describe_type", "list_objects", "get_object"].some((n) => ask.ROUTE_READ_TOOLS.has(n) || ask.ROUTE_PREVIEW_TOOLS.has(n)), "질문 경로 목록에 일반 읽기 도구가 없다")
  } finally {
    await prisma.evidence.deleteMany({ where: { objectId: { in: [intId, pubId] } } })
    await prisma.objectRevision.deleteMany({ where: { objectId: { in: [intId, pubId] } } })
    await prisma.companyRecord.deleteMany({ where: { id: { in: [intId, pubId] } } })
    const left = await prisma.companyRecord.count({ where: { source: "verify-object-read" } })
    check(left === 0, `시험 행 지움(남은 ${left})`)
  }

  // ─── 등록 3유형 읽기 실측(심은 행 없이 스냅숏 그대로) ───
  const me = callers[1].c
  for (const type of ["record", "grant_decision", "org"]) {
    const t0 = performance.now()
    const list = await runTool("list_objects", { type, limit: 50 }, me)
    const t1 = performance.now()
    const text = "text" in list ? list.text : ""
    const first = /\[([0-9a-f-]{36})\]/.exec(text)?.[1]
    const lines = text.split("\n").filter((l) => l.startsWith("- [")).length
    let getMs = 0, getLines = 0
    if (first) {
      const g0 = performance.now()
      const g = await runTool("get_object", { type, id: first, include: ["links", "history", "evidence"] }, me)
      getMs = performance.now() - g0
      getLines = "text" in g ? g.text.split("\n").length : -1
    }
    check(lines > 0 && getLines > 1, `${type}: list_objects ${lines}줄 ${(t1 - t0).toFixed(0)}ms · get_object ${getLines}줄 ${getMs.toFixed(0)}ms`)
  }
  // ─── 거를 수 있는 칸 × 연산, 정렬 칸 × 방향을 모두 한 번씩 — Prisma 가 거절하는 조합이 없어야 한다 ───
  const { OBJECT_TYPES, OPTION_SET_MAP } = await import("@/lib/objects/index")
  const { FILTER_OPS } = await import("@/lib/objects/read")
  const sample: Record<string, string> = { text: "가", longtext: "가", url: "http", option: "", date: "2025-01-01", datetime: "2025-01-01", number: "1", money_krw: "1", bool: "true", ref: "x", person: "x" }
  let combos = 0
  const bad: string[] = []
  for (const def of OBJECT_TYPES) {
    for (const f of def.fields.filter((x) => x.filterable))
      for (const op of FILTER_OPS) {
        const opt = f.optionSetKey ? OPTION_SET_MAP.get(f.optionSetKey)!.options : []
        const value = op === "is_empty" ? "true" : f.optionSetKey ? (op === "in" ? opt.slice(0, 2).map((o) => o.key).join(",") : opt[0].key) : sample[f.dataType]
        const r = await runTool("list_objects", { type: def.key, filters: [{ field: f.key, op, value }] }, me).catch((e: Error) => ({ error: `던짐: ${e.message.slice(-200)}` }))
        combos++
        // 쓸 수 없는 조합은 도구가 문장으로 거절한다(오류 글에 「쓸 수 없습니다」). 그 밖의 오류는 DB 가 거절한 것이다
        if ("error" in r && !/쓸 수 없습니다/.test(r.error)) bad.push(`${def.key}.${f.key} ${op}: ${r.error.slice(0, 160)}`)
      }
    for (const f of def.fields.filter((x) => x.sortable))
      for (const sort of [f.key, `-${f.key}`]) {
        const r = await runTool("list_objects", { type: def.key, sort, limit: 3 }, me).catch((e: Error) => ({ error: `던짐: ${e.message.slice(-200)}` }))
        combos++
        if ("error" in r) bad.push(`${def.key} sort ${sort}: ${r.error.slice(0, 160)}`)
      }
    const r = await runTool("list_objects", { type: def.key, limit: 3 }, me).catch((e: Error) => ({ error: `던짐: ${e.message.slice(-200)}` }))
    combos++
    if ("error" in r) bad.push(`${def.key} 기본 정렬: ${r.error.slice(0, 160)}`)
  }
  check(!bad.length, `거르기 · 정렬 조합 ${combos}개를 DB 에서 — 거절 ${bad.length}${bad.length ? `\n  ${bad.join("\n  ")}` : ""}`)

  const f0 = performance.now()
  const sel = await runTool("list_objects", { type: "grant_decision", filters: [{ field: "stage", op: "in", value: "selected,in_progress,completed" }], sort: "-deadline", limit: 50 }, me)
  check("text" in sel, `grant_decision 선정 · 수행 · 완료 거르기 ${"text" in sel ? sel.text.split("\n").filter((l) => l.startsWith("- [")).length : "오류"}줄 ${(performance.now() - f0).toFixed(0)}ms`)
}

main()
  .catch((e) => {
    console.error(e)
    failed++
  })
  .finally(async () => {
    await prisma.$disconnect()
    console.log(failed ? `실패 ${failed}` : "모두 통과")
    process.exit(failed ? 1 : 0)
  })
