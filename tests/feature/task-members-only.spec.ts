/**
 * 업무별 「참여자만」(Task.visibility = MEMBERS) — 2026-12-28, 업무방 분리 1단계.
 * 「참여자만」 업무는 지시자 · 담당자만 카드 · 업무방 대화 · 첨부를 본다. 관리자 · 다른 직원 · 다른 인턴은 어디서도 보지 못한다.
 * 공개 업무는 예전처럼 직원 누구나 보고, 업무 스레드는 전사방(옛 글)과 업무방(새 글)에 걸쳐 끊기지 않는다.
 *
 * 차림
 *   P  공개 업무 — 다른 인턴(B)이 담당. B 의 범위 뿌리
 *   M  「참여자만」 업무, P 의 하위 — 지시 사원1, 담당 인턴 A. 전사방에 옛 글 하나, 업무방(TASK)에 새 글 하나(첨부), 카드 첨부 하나
 *   Q  공개 업무 — 전사방 옛 글 하나, 업무방 새 글 하나
 */
import { createHash, randomBytes } from "node:crypto"
import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { hashSync } from "bcryptjs"
import { PrismaClient } from "../../generated/prisma/client"
import { DEMO_PASSWORD, hideSurveyBanner, quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 에 사람 · 업무를 만든다 — 로컬 DB 에서만")
test.describe.configure({ mode: "serial" })
test.setTimeout(120_000)

const prisma = new PrismaClient()
const tag = `참여자만${Date.now().toString(36)}`
const INTERN_A = `${tag}인턴A`
const INTERN_B = `${tag}인턴B`
const TOKEN_NAME = `시험 참여자만 ${tag}`
const ids: Record<string, string> = {}
let adminToken = ""
let s1Token = ""

async function loginAs(page: Page, name: string) {
  await hideSurveyBanner(page)
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  })
  await page.goto("/login")
  await page.getByRole("textbox", { name: "이름" }).fill(name)
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 20_000 })
}

async function mcp(request: APIRequestContext, token: string, name: string, args: Record<string, unknown>) {
  const res = await request.post("/api/ip-mcp", {
    headers: { authorization: `Bearer ${token}` },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  })
  expect(res.ok()).toBe(true)
  const body = (await res.json()) as { result?: { content?: { text: string }[] } }
  return body.result?.content?.map((c) => c.text).join("\n") ?? ""
}

const listIds = async (request: APIRequestContext, url: string) => {
  const res = await request.get(url)
  if (!res.ok()) return { status: res.status(), ids: [] as string[] }
  const data = (await res.json()) as { id: string }[] | { messages: { id: string }[] } | { tasks: { id: string }[] }
  const rows = Array.isArray(data) ? data : "messages" in data ? data.messages : data.tasks
  return { status: res.status(), ids: rows.map((r) => r.id) }
}

test.beforeAll(async () => {
  const [lead, s1] = await Promise.all([
    prisma.user.findFirstOrThrow({ where: { name: "팀장" }, select: { id: true } }),
    prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
  ])
  ids.lead = lead.id
  ids.s1 = s1.id
  const a = await prisma.user.create({ data: { name: INTERN_A, role: "INTERN", position: "인턴", passwordHash: hashSync(DEMO_PASSWORD, 10) } })
  const b = await prisma.user.create({ data: { name: INTERN_B, role: "INTERN", position: "인턴", passwordHash: hashSync(DEMO_PASSWORD, 10) } })
  ids.a = a.id
  ids.b = b.id
  const p = await prisma.task.create({ data: { name: `${tag} 공개 상위P`, slug: `${tag}-p`.toLowerCase(), instructorId: lead.id, assignees: { create: [{ userId: b.id }] } } })
  const m = await prisma.task.create({
    data: {
      name: `${tag} 인적사항M`, slug: `${tag}-m`.toLowerCase(), instructorId: s1.id, parentTaskId: p.id, visibility: "MEMBERS",
      background: `${tag} 카드 배경 비밀`, assignees: { create: [{ userId: a.id }] },
    },
  })
  const q = await prisma.task.create({ data: { name: `${tag} 공개Q`, slug: `${tag}-q`.toLowerCase(), instructorId: lead.id } })
  Object.assign(ids, { p: p.id, m: m.id, q: q.id })
  // 업무방(TASK, id = 업무 id)
  await prisma.chatRoom.createMany({ data: [{ id: m.id, kind: "TASK", name: m.name }, { id: q.id, kind: "TASK", name: q.name }] })
  const mOld = await prisma.chatMessage.create({ data: { roomId: "default-room", authorId: s1.id, taskId: m.id, threadOnly: true, content: `${tag} M 옛 글` } })
  const mNew = await prisma.chatMessage.create({ data: { roomId: m.id, authorId: a.id, taskId: m.id, threadOnly: true, content: `${tag} M 주민등록번호 글` } })
  const qOld = await prisma.chatMessage.create({ data: { roomId: "default-room", authorId: lead.id, taskId: q.id, content: `${tag} Q 옛 글` } })
  const qNew = await prisma.chatMessage.create({ data: { roomId: q.id, authorId: lead.id, taskId: q.id, threadOnly: true, content: `${tag} Q 새 글` } })
  Object.assign(ids, { mOld: mOld.id, mNew: mNew.id, qOld: qOld.id, qNew: qNew.id })
  const f1 = await prisma.file.create({ data: { name: `${tag}-신분증.png`, path: `_e2e/${tag}-1.png`, size: 1, mimeType: "image/png", messageId: mNew.id, taskId: m.id } })
  const f2 = await prisma.file.create({ data: { name: `${tag}-카드.pdf`, path: `_e2e/${tag}-2.pdf`, size: 1, mimeType: "application/pdf", taskId: m.id } })
  Object.assign(ids, { f1: f1.id, f2: f2.id })
  adminToken = `hadd_${randomBytes(24).toString("hex")}`
  const hash = createHash("sha256").update(adminToken).digest("hex")
  await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${lead.id}, ${TOKEN_NAME}, ${hash}, ${adminToken.slice(0, 12)})`
  // 지시자(사원1) — 참여자로 MCP 에 쓴다
  s1Token = `hadd_${randomBytes(24).toString("hex")}`
  const s1Hash = createHash("sha256").update(s1Token).digest("hex")
  await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${s1.id}, ${TOKEN_NAME}, ${s1Hash}, ${s1Token.slice(0, 12)})`
})

test.afterAll(async () => {
  await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${TOKEN_NAME}`
  await prisma.$disconnect()
})

/** 참여자가 아닌 사람 — 카드 · 대화 · 첨부 어디에도 M 이 없다 */
async function expectHidden(page: Page) {
  const r = page.request
  expect((await listIds(r, "/api/tasks")).ids).not.toContain(ids.m)
  expect((await r.get(`/api/tasks/${ids.m}`)).status()).toBe(404)
  expect((await r.get(`/api/chat/task-rooms/${ids.m}`)).status()).toBe(404)
  expect((await r.get(`/api/chat/messages?roomId=default-room&taskId=${ids.m}`)).status()).toBe(403)
  expect((await r.get(`/api/chat/messages?roomId=${ids.m}`)).status()).toBe(403)
  const company = await listIds(r, "/api/chat/messages?roomId=default-room&take=100")
  expect(company.ids).not.toContain(ids.mOld)
  expect(company.ids).not.toContain(ids.mNew)
  for (const f of [ids.f1, ids.f2]) expect((await r.get(`/api/files/${f}`)).status()).toBe(404)
  // 업무 목록 · 보드 화면(서버가 그린 HTML)에도 이름이 없다
  const html = await (await r.get("/tasks")).text()
  expect(html).not.toContain(`${tag} 인적사항M`)
  // 상세 화면 — 흐름으로 그려 상태 코드는 200 일 수 있다(notFound 화면). 이름 · 배경이 실리지 않는지 본다
  const detail = await (await r.get(`/tasks/${ids.m}`)).text()
  expect(detail).not.toContain(`${tag} 인적사항M`)
  expect(detail).not.toContain("카드 배경 비밀")
}

test("관리자(팀장) — 「참여자만」 업무는 목록 · 상세 · 업무방 · 첨부 · MCP 어디에도 없다", async ({ page }) => {
  await quickLogin(page, "팀장")
  await expectHidden(page)
  const list = await mcp(page.request, adminToken, "list_tasks", { query: tag })
  expect(list).not.toContain("인적사항M")
  expect(list).toContain(`${tag} 공개Q`)
  expect(await mcp(page.request, adminToken, "get_task", { task: `${tag}-m`.toLowerCase() })).not.toContain("카드 배경 비밀")
  expect(await mcp(page.request, adminToken, "list_chat", { view: "task", task: `${tag}-m`.toLowerCase() })).not.toContain("주민등록번호")
  expect(await mcp(page.request, adminToken, "read_file", { file: ids.f1 })).not.toContain("신분증")
})

test("다른 직원(사원3) — 보지 못한다", async ({ page }) => {
  await quickLogin(page, "사원3")
  await expectHidden(page)
})

test("다른 인턴(B) — 범위 안(자기 업무의 하위)이어도 「참여자만」 업무는 보지 못한다", async ({ page }) => {
  await loginAs(page, INTERN_B)
  expect((await listIds(page.request, "/api/tasks")).ids).toContain(ids.p)
  await expectHidden(page)
})

test("참여자(지시 사원1 · 담당 인턴 A) — 카드 · 옛 글 · 새 글 · 첨부를 모두 본다", async ({ browser }) => {
  for (const who of ["사원1", INTERN_A] as const) {
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    if (who === "사원1") await quickLogin(page, "사원1")
    else await loginAs(page, who)
    const r = page.request
    expect((await listIds(r, "/api/tasks")).ids).toContain(ids.m)
    expect((await r.get(`/api/tasks/${ids.m}`)).status()).toBe(200)
    const thread = await listIds(r, `/api/chat/messages?roomId=default-room&taskId=${ids.m}`)
    expect(thread.ids).toEqual(expect.arrayContaining([ids.mOld, ids.mNew]))
    const room = (await (await r.get(`/api/chat/task-rooms/${ids.m}`)).json()) as { messages: { id: string; files: { id: string }[] }[] }
    expect(room.messages.map((m) => m.id)).toEqual(expect.arrayContaining([ids.mOld, ids.mNew]))
    expect(room.messages.find((m) => m.id === ids.mNew)?.files.map((f) => f.id)).toContain(ids.f1)
    expect((await r.get(`/api/files/${ids.f1}`)).status()).not.toBe(404)
    // 참여자에게도 전사방에는 섞이지 않는다
    expect((await listIds(r, "/api/chat/messages?roomId=default-room&take=100")).ids).not.toContain(ids.mNew)
    await ctx.close()
  }
})

test("공개 업무 — 업무방 새 글과 전사방 옛 글이 한 스레드로 이어지고, 새 글은 전사방에 없다", async ({ page }) => {
  await quickLogin(page, "사원3")
  const thread = await listIds(page.request, `/api/chat/messages?roomId=default-room&taskId=${ids.q}`)
  expect(thread.ids).toEqual(expect.arrayContaining([ids.qOld, ids.qNew]))
  const room = (await (await page.request.get(`/api/chat/task-rooms/${ids.q}`)).json()) as { messages: { id: string }[] }
  expect(room.messages.map((m) => m.id)).toEqual(expect.arrayContaining([ids.qOld, ids.qNew]))
  const company = await listIds(page.request, "/api/chat/messages?roomId=default-room&take=100")
  expect(company.ids).toContain(ids.qOld)
  expect(company.ids).not.toContain(ids.qNew)
})

// 2026-12-28 사고 — MCP post_message(task=「참여자만」 업무)가 업무방이 아니라 전사방에 taskId 없이 올라갔다
test("MCP post_message — 참여자는 「참여자만」 업무방에 쓰고, 참여자가 아니면 오류만 받고 전사방에도 남지 않는다", async ({ page }) => {
  const slug = `${tag}-m`.toLowerCase()
  const mine = `${tag} MCP 참여자 보고`
  const text = await mcp(page.request, s1Token, "post_message", { task: slug, content: mine })
  expect(text).toContain("올렸습니다")
  const rows = await prisma.chatMessage.findMany({ where: { content: { contains: mine } }, select: { roomId: true, taskId: true, threadOnly: true } })
  expect(rows).toEqual([{ roomId: ids.m, taskId: ids.m, threadOnly: true }])

  // 참여자가 아닌 관리자 — 업무를 못 찾는다는 답만. 어느 방에도 글이 생기지 않는다
  const theirs = `${tag} MCP 남의 글`
  const denied = await mcp(page.request, adminToken, "post_message", { task: slug, content: theirs })
  expect(denied).not.toContain("올렸습니다")
  expect(await prisma.chatMessage.count({ where: { content: { contains: theirs } } })).toBe(0)
})
