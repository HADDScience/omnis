// 옴니스 코어 P6 확인 — 로컬 DB(localhost 만)에서 실제 경로로:
//   1) 교집합 보는 사람(audienceViewer)  2) OBJECT 조각 검색(types · 공개 범위) — 질문 경로 · 앱 AI · MCP 세 경로
//   3) 검색 직전 처리(화면 쓰기 → ObjectChange → 검색이 새 제목을 찾는다)  4) 도구 임베딩 · 「핵심 + 검색」 고르기
//   5) (--ask) 질문 경로 dryRun 한 번 — ASK_TOOL_SELECTION=core_search 로 실은 도구 수 · 물러서기 여부
//
//   DATABASE_URL=postgresql://…@localhost:5433/<복제본> GEMINI_API_KEY=… npx tsx scripts/verify-ask-tools.ts [--ask]
//
// Gemini 임베딩을 부른다(로컬 키). OBJECT 조각이 없으면 reconcileObjectIndex 로 먼저 만든다. 고친 행은 finally 에서 되돌린다.
import { prisma } from "@/lib/db"
import { retrieveHybrid } from "@/lib/embeddings"
import { embedTexts as embedTextsForVerify } from "@/lib/ai"
import { audienceViewer, viewerFor } from "@/lib/objects/viewer"
import { processBeforeSearch } from "@/lib/objects/search"
import { reconcileObjectIndex } from "@/lib/objects/consumer"
import { selectRouteTools, toolVectors } from "@/lib/ask-tools"
import { routeToolDeclarations } from "@/lib/omnis-ask"
import { OMNIS_TOOLS, runTool, type Caller } from "@/lib/omnis-mcp"
import { runReadTool } from "@/lib/agent/tools"
import { getIpAccess } from "@/lib/ip-data"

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

async function main() {
  // 1) 교집합
  const a = await audienceViewer()
  const users = await prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true, role: true } })
  const each = await Promise.all(users.map(async (u) => viewerFor({ userId: u.id, role: u.role === "ADMIN" ? "ADMIN" : "MEMBER", ip: await getIpAccess(u.id) })))
  const expect = [...each[0].tokens].filter((t) => each.every((v) => v.tokens.has(t))).sort()
  check(a.active && [...a.tokens].sort().join() === expect.join(), `교집합 보는 사람 — 재직 ${users.length}명 · 토큰 ${[...a.tokens].sort().join(", ")}`)
  const roomsOfSome = new Set(each.flatMap((v) => [...v.tokens].filter((t) => t.startsWith("room:"))))
  check([...roomsOfSome].every((t) => a.tokens.has(t) === each.every((v) => v.tokens.has(t))), `방 토큰 ${roomsOfSome.size}개 중 모두가 든 방만 남음(${[...a.tokens].filter((t) => t.startsWith("room:")).length})`)

  // 2) OBJECT 조각
  const n = await prisma.embeddingChunk.count({ where: { source: "OBJECT", typeKey: { in: ["record", "grant_decision", "org"] } } })
  if (n === 0) {
    const t0 = Date.now()
    const r = await reconcileObjectIndex()
    console.log(`  (OBJECT 조각이 없어 대조로 만듦 — 행 ${r.rows} · 임베딩 ${r.embedded} · ${((Date.now() - t0) / 1000).toFixed(1)}초)`)
  }
  const target = await prisma.companyRecord.findFirst({ where: { visibility: "PUBLIC", kind: "AWARD" }, orderBy: { startsOn: "desc" } })
  const internal = await prisma.companyRecord.findFirst({ where: { visibility: "INTERNAL" } })
  if (!target) throw new Error("공개 수상 연혁이 없다")
  const q = target.title
  const hits = (await retrieveHybrid(q, { limit: 8, types: ["record"], visibleTo: [...a.tokens] })).chunks
  check(hits.length > 0 && hits.every((c) => c.source === "OBJECT") && hits.some((c) => c.sourceId === `record:${target.id}`), `types:[record] 검색 — ${hits.length}건 모두 OBJECT · 「${q.slice(0, 20)}…」 찾음`)
  const plain = (await retrieveHybrid(q, { limit: 20 })).chunks
  check(plain.every((c) => c.source !== "OBJECT"), "types 없는 검색에는 OBJECT 조각 · 도구 조각이 없다(예전과 같다)")
  if (internal) {
    const ext = (await retrieveHybrid(internal.title, { limit: 20, types: ["record"], visibleTo: [] })).chunks
    const mem = (await retrieveHybrid(internal.title, { limit: 20, types: ["record"], visibleTo: ["internal"] })).chunks
    check(!ext.some((c) => c.sourceId === `record:${internal.id}`) && mem.some((c) => c.sourceId === `record:${internal.id}`), "대외비 연혁 — 빈 토큰(외부)에는 없고 internal 에는 있다")
  }

  // 세 경로의 search_knowledge(types)
  const me = users[0]
  const caller: Caller = { userId: me.id, name: me.name, role: me.role === "ADMIN" ? "ADMIN" : "MEMBER", ip: await getIpAccess(me.id), intern: null }
  const mcp = await runTool("search_knowledge", { query: q, types: ["record"], sources: [] }, caller)
  check("text" in mcp && mcp.text.includes(q.slice(0, 10)), "MCP search_knowledge(types) — 찾음")
  const bad = await runTool("search_knowledge", { query: q, types: ["tool"] }, caller)
  check("error" in bad && /유형이 없습니다/.test(bad.error), "MCP types:[tool] — 도구 조각은 유형이 아니라 거절")
  const agent = await runReadTool("search_knowledge", { query: q, types: ["record"] }, caller, [])
  check(agent.text.includes(q.slice(0, 10)) && agent.sources.some((s) => s.source === "OBJECT"), "앱 AI search_knowledge(types) — 찾음 · 출처 OBJECT")

  // 3) 검색 직전 처리 — 화면과 같은 쓰기(트리거) → 처리 → 새 제목 검색
  const marker = `ZQ-P6 검색직전 ${Date.now()}`
  const before = await prisma.objectChange.count({ where: { processedAt: null } })
  await prisma.companyRecord.update({ where: { id: target.id }, data: { title: marker } })
  try {
    const pending = await prisma.objectChange.count({ where: { processedAt: null } })
    const r = await processBeforeSearch()
    const left = await prisma.objectChange.count({ where: { processedAt: null } })
    const found = (await retrieveHybrid(marker, { limit: 5, types: ["record"], visibleTo: [...a.tokens] })).chunks
    check(pending > before && left < pending && found.some((c) => c.sourceId === `record:${target.id}` && c.title.includes("ZQ-P6")), `검색 직전 처리 — 밀린 ${pending} → ${left} · ${r.ms}ms(기다림 ${r.waited}) · 새 제목으로 찾음`)
  } finally {
    await prisma.companyRecord.update({ where: { id: target.id }, data: { title: q } })
    await processBeforeSearch()
  }

  // 4) 도구 임베딩 · 고르기
  const all = routeToolDeclarations(OMNIS_TOOLS)
  await prisma.embeddingChunk.deleteMany({ where: { source: "OBJECT", typeKey: "tool" } })
  const cold = await selectRouteTools("올해 받은 수상 정리해줘", all, { mode: "core_search", embed: embedTextsForVerify, tenant: "verify-cold" })
  const t1 = Date.now()
  await toolVectors(all, embedTextsForVerify, "verify-cold") // 첫 고르기가 뒤에서 이어 가던 준비가 끝나기를 기다린다
  const prepMs = Date.now() - t1 + cold.ms.total
  const tools = await prisma.embeddingChunk.count({ where: { source: "OBJECT", typeKey: "tool" } })
  const warmMs: number[] = []
  let warm = cold
  for (const question of ["올해 받은 수상 정리해줘", "재고 얼마나 남았어?", "다음 주 일정", "상표 출원 어디까지 됐어?", "견적서 보낸 기관 목록"]) {
    warm = await selectRouteTools(question, all, { mode: "core_search", embed: embedTextsForVerify, tenant: "verify-cold" })
    warmMs.push(warm.fallback ? -1 : warm.ms.total)
  }
  // 준비 뒤 고르기는 질문 임베딩 한 번 — 기준(SELECT_BUDGET_MS, 기본 1200ms)을 넘기면 전부 싣기로 물러선다(해는 없다). 다섯 번 중 셋 이상 고르면 통과로 보고 값은 그대로 남긴다
  check(tools === all.length && warmMs.filter((m) => m >= 0).length >= 3, `도구 임베딩 ${tools}/${all.length} — 첫 고르기 ${cold.fallback ?? "바로"}(${cold.ms.total}ms), 준비 끝까지 약 ${prepMs}ms · 준비 뒤 고르기 5번 ${warmMs.join(" · ")}ms(-1 = 물러섬) · ${warm.tools.length}개`)
  if (!warm.fallback) console.log(`  마지막 질문에 실은 도구: ${warm.tools.map((t) => t.name).join(", ")}`)
  const reload = await selectRouteTools("이번 달 마감 과제", all, { mode: "core_search", embed: embedTextsForVerify, tenant: "verify-reload" })
  check(!reload.fallback && reload.tools.some((t) => t.name === "list_grant_decisions"), `DB 의 도구 벡터를 다시 읽어 고르기(새 캐시) — ${reload.ms}ms · list_grant_decisions 실림`)

  // 5) 질문 경로 dryRun
  if (process.argv.includes("--ask")) {
    process.env.ASK_TOOL_SELECTION = "core_search"
    const { askOmnisRoute } = await import("@/lib/omnis-ask")
    for (const question of ["올해 받은 수상 정리해줘", "이번 달 마감인 국가과제 알려줘"]) {
      const r = await askOmnisRoute(question, me.id, { dryRun: true })
      check(r.meta?.tools?.selection === "core_search" && !!r.answer, `질문 경로 dryRun 「${question}」 — 실은 도구 ${r.meta?.tools?.offered}개${r.meta?.tools?.fallback ? ` · 물러섬 ${r.meta.tools.fallback}` : ""} · 부른 도구 ${r.meta?.trace.map((t) => t.tool).join(", ")} · 입력 ${r.meta?.usage.promptTokens}토큰`)
    }
  }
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
