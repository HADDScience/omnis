/**
 * 「참여자만」 업무 만들기 — 2026-12-28, 업무방 분리 5단계 일부.
 * 화면(업무 만들기 창이 보내는 POST /api/tasks visibility) · MCP create_task(visibility members) 로 만든 업무는
 *  - 지시 원문 · 카드 · 업무방 글이 업무방(TASK, id = 업무 id)에 저장되고 전사방에는 없다
 *  - 지시자 · 담당자만 목록 · 상세 · 업무방에서 본다. 관리자 · 다른 직원은 목록 · 상세 · 업무방 · 전사방 · 업무 화면 · MCP 어디서도 못 본다
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { expect, test, type APIRequestContext } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, type DemoUser } from "./_setup"

const COMPANY = "default-room"
const stamp = `${Date.now()}-${randomUUID().slice(0, 6)}`
const TOKEN_NAME = `시험 참여자만 만들기 ${stamp}`
test.describe.configure({ mode: "serial" })

const prisma = new PrismaClient()
let token = ""
const made: { id: string; slug: string; name: string; by: DemoUser; to: DemoUser }[] = []

async function mcp(request: APIRequestContext, name: string, args: Record<string, unknown>) {
  const res = await request.post("/api/ip-mcp", {
    headers: { authorization: `Bearer ${token}` },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  })
  expect(res.ok()).toBe(true)
  const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean } }
  return { text: body.result?.content?.map((c) => c.text).join("\n") ?? "", isError: body.result?.isError ?? false }
}

const ids = async (request: APIRequestContext, url: string) => {
  const res = await request.get(url)
  if (!res.ok()) return [] as string[]
  const data = (await res.json()) as { id: string }[] | { messages: { id: string }[] }
  return (Array.isArray(data) ? data : data.messages).map((r) => r.id)
}

test.beforeAll(async () => {
  const lead = await prisma.user.findFirstOrThrow({ where: { name: "팀장" }, select: { id: true } })
  token = `hadd_${randomBytes(24).toString("hex")}`
  const hash = createHash("sha256").update(token).digest("hex")
  await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${lead.id}, ${TOKEN_NAME}, ${hash}, ${token.slice(0, 12)})`
})

test.afterAll(async () => {
  await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${TOKEN_NAME}`
  await prisma.$disconnect()
})

test("화면 경로(POST /api/tasks visibility MEMBERS) — 업무방에 저장되고 「참여자만」으로 만들어진다", async ({ page }) => {
  await login(page, "사원1")
  const name = `인적사항 받기 화면 ${stamp}`
  const res = await page.request.post("/api/tasks", {
    data: { name, ownerNames: ["사원2"], rawCommand: `/업무 ${name} 사원2`, postToChat: true, visibility: "MEMBERS", checklist: [] },
  })
  expect(res.status(), await res.text()).toBeLessThan(300)
  const t = await prisma.task.findFirstOrThrow({ where: { name }, select: { id: true, slug: true, visibility: true } })
  expect(t.visibility).toBe("MEMBERS")
  made.push({ id: t.id, slug: t.slug, name, by: "사원1", to: "사원2" })
  const rows = await prisma.chatMessage.findMany({ where: { taskId: t.id }, select: { roomId: true, kind: true } })
  expect(rows.length, "지시 원문 · 카드").toBeGreaterThanOrEqual(2)
  for (const r of rows) expect(r.roomId, `${r.kind} 은 업무방`).toBe(t.id)
  // 잘못된 값은 거절
  const bad = await page.request.post("/api/tasks", { data: { name: `${name} x`, ownerNames: ["사원2"], visibility: "SECRET" } })
  expect(bad.status()).toBe(400)
})

test("MCP create_task visibility members — 업무방에 저장되고 「참여자만」", async ({ page }) => {
  const name = `인적사항 받기 MCP ${stamp}`
  const r = await mcp(page.request, "create_task", { name, assignees: ["사원2"], instruction: `${name} 지시`, visibility: "members" })
  expect(r.isError, r.text).toBe(false)
  expect(r.text).toContain("참여자만")
  const t = await prisma.task.findFirstOrThrow({ where: { name }, select: { id: true, slug: true, visibility: true } })
  expect(t.visibility).toBe("MEMBERS")
  made.push({ id: t.id, slug: t.slug, name, by: "팀장", to: "사원2" })
  const rows = await prisma.chatMessage.findMany({ where: { taskId: t.id }, select: { roomId: true } })
  for (const row of rows) expect(row.roomId).toBe(t.id)
})

test("담당자가 업무방에 글을 쓰면 업무방에 저장되고, 참여자는 모두 본다", async ({ page }) => {
  await login(page, "사원2")
  for (const t of made) {
    const line = `주민등록번호 들어간 글 ${t.slug}`
    const res = await page.request.post("/api/chat/messages", { data: { roomId: COMPANY, taskId: t.id, content: line } })
    expect(res.status()).toBe(201)
    const { id } = (await res.json()) as { id: string }
    expect((await prisma.chatMessage.findUniqueOrThrow({ where: { id }, select: { roomId: true } })).roomId).toBe(t.id)
    expect(await ids(page.request, `/api/chat/messages?roomId=${COMPANY}&taskId=${t.id}`)).toContain(id)
    expect((await page.request.get(`/api/tasks/${t.id}`)).status()).toBe(200)
  }
})

for (const who of ["팀장", "사원3"] as const) {
  test(`참여자가 아닌 ${who} — 목록 · 상세 · 업무방 · 전사방 · 업무 화면에서 보이지 않는다`, async ({ page }) => {
    await login(page, who)
    const list = (await (await page.request.get("/api/tasks")).json()) as { id: string }[] | { tasks: { id: string }[] }
    const listIds = (Array.isArray(list) ? list : list.tasks).map((t) => t.id)
    const company = await ids(page.request, `/api/chat/messages?roomId=${COMPANY}&take=100`)
    const html = await (await page.request.get("/tasks")).text()
    for (const t of made) {
      if (t.by === who) continue
      expect(listIds).not.toContain(t.id)
      expect((await page.request.get(`/api/tasks/${t.id}`)).status()).toBe(404)
      expect((await page.request.get(`/api/chat/messages?roomId=${COMPANY}&taskId=${t.id}`)).status()).toBe(403)
      // 상세 화면은 흐름으로 그려 200(notFound 화면)일 수 있다 — 이름이 실리지 않는지 본다
      expect(await (await page.request.get(`/tasks/${t.id}`)).text()).not.toContain(t.name)
      expect(html).not.toContain(t.name)
      const rows = await prisma.chatMessage.findMany({ where: { taskId: t.id }, select: { id: true } })
      for (const r of rows) expect(company).not.toContain(r.id)
      // 쓰기도 막힌다
      expect((await page.request.post("/api/chat/messages", { data: { roomId: COMPANY, taskId: t.id, content: "끼어들기" } })).status()).toBe(404)
    }
  })
}

test("MCP — 만든 사람이 아닌 「참여자만」 업무는 list_tasks · get_task 에 없다(팀장 토큰, 사원1 이 만든 업무)", async ({ page }) => {
  const other = made.find((t) => t.by === "사원1")!
  expect((await mcp(page.request, "list_tasks", { query: stamp })).text).not.toContain(other.name)
  const got = await mcp(page.request, "get_task", { task: other.slug })
  expect(got.text).not.toContain("주민등록번호")
  // 내가 지시자인 업무는 보인다
  const mine = made.find((t) => t.by === "팀장")!
  expect((await mcp(page.request, "get_task", { task: mine.slug })).text).toContain("주민등록번호")
})
