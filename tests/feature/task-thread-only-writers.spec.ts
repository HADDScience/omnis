/**
 * 업무를 만들거나 업무에 쓰는 길은 모두 업무방 글로 남는다(ChatMessage.threadOnly) — 2026-12-28, 업무방 분리 0단계.
 * 예전에는 MCP create_task 의 지시 원문 · 카드와 post_message(task) 가 전사방 화면에 그대로 떴다.
 * 지키는 것:
 *  - MCP create_task 의 원문 · TASK_CREATED 카드, MCP post_message(task) 글: threadOnly, 전사방 API 목록에 없고 업무방에는 있다
 *  - 전사방 첫 화면(서버에서 그리는 첫 페이지)에도 업무방 글이 없다 — 이 조건이 빠져 첫 페이지에만 보였다
 *  - MCP post_message 를 task 없이 #슬러그 로 쓴 글은 전사방 글로 남는다(대조군)
 *  - 2 · 3단계(2026-12-28): 업무 글은 업무방(ChatRoom TASK, id = 업무 id)에 저장된다. 화면 업무방 입력창(POST /api/chat/messages + taskId)도 같다
 */
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { expect, test, type APIRequestContext } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login, type DemoUser } from "./_setup"

const COMPANY = "default-room"
const WHO: DemoUser = "팀장"
const ASSIGNEE: DemoUser = "사원1"
const stamp = `${Date.now()}-${randomUUID().slice(0, 6)}`
const TOKEN_NAME = `시험 업무방 글 ${stamp}`

test.describe.configure({ mode: "serial" })

test.describe("업무 글 쓰기 길은 전사방에 섞이지 않는다", () => {
  const prisma = new PrismaClient()
  let token = ""
  let taskId = ""

  async function call(request: APIRequestContext, name: string, args: Record<string, unknown>) {
    const res = await request.post("/api/ip-mcp", {
      headers: { authorization: `Bearer ${token}` },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    })
    expect(res.ok(), "MCP 응답").toBe(true)
    const body = (await res.json()) as { result?: { content?: { text: string }[]; isError?: boolean } }
    return { text: body.result?.content?.map((c) => c.text).join("\n") ?? "", isError: body.result?.isError ?? false }
  }

  const companyIds = async (request: APIRequestContext, task?: string) => {
    const qs = new URLSearchParams({ roomId: COMPANY, ...(task ? { taskId: task } : {}) })
    const res = await request.get(`/api/chat/messages?${qs}`)
    expect(res.ok()).toBe(true)
    const data = (await res.json()) as { id: string }[] | { messages: { id: string }[] }
    return (Array.isArray(data) ? data : data.messages).map((m) => m.id)
  }

  test.beforeAll(async () => {
    const me = await prisma.user.findFirstOrThrow({ where: { name: WHO }, select: { id: true } })
    token = `hadd_${randomBytes(24).toString("hex")}`
    const hash = createHash("sha256").update(token).digest("hex")
    await prisma.$executeRaw`INSERT INTO ip.mcp_tokens (user_id, name, token_hash, prefix) VALUES (${me.id}, ${TOKEN_NAME}, ${hash}, ${token.slice(0, 12)})`
  })

  test.afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM ip.mcp_tokens WHERE name = ${TOKEN_NAME}`
    if (taskId) {
      await prisma.chatMention.deleteMany({ where: { message: { taskId } } })
      await prisma.chatMessage.deleteMany({ where: { taskId } })
      await prisma.chatRoom.deleteMany({ where: { id: taskId } })
    }
    await prisma.$disconnect()
  })

  test("MCP create_task · post_message(task) 글은 업무방에만, 전사방 첫 화면에도 없다", async ({ page }) => {
    const instruction = `지시 원문 ${stamp}`
    const made = await call(page.request, "create_task", { name: `업무방 글 시험 ${stamp}`, assignees: [ASSIGNEE], instruction })
    expect(made.isError, made.text).toBe(false)
    const task = await prisma.task.findFirstOrThrow({ where: { name: `업무방 글 시험 ${stamp}` }, select: { id: true, slug: true } })
    taskId = task.id

    const threadLine = `업무에 쓴 글 ${stamp}`
    const posted = await call(page.request, "post_message", { task: task.slug, content: threadLine })
    expect(posted.isError, posted.text).toBe(false)
    const controlLine = `전사방에서 이은 글 ${stamp}`
    const control = await call(page.request, "post_message", { content: `#${task.slug} ${controlLine}` })
    expect(control.isError, control.text).toBe(false)

    const rows = await prisma.chatMessage.findMany({
      where: { taskId: task.id, authorId: { not: "system" } },
      select: { id: true, kind: true, content: true, threadOnly: true, roomId: true },
    })
    const byText = (t: string) => rows.find((r) => r.content.includes(t))
    expect(byText(instruction)?.threadOnly, "지시 원문").toBe(true)
    expect(rows.find((r) => r.kind === "TASK_CREATED")?.threadOnly, "업무 카드").toBe(true)
    expect(byText(threadLine)?.threadOnly, "post_message(task)").toBe(true)
    expect(byText(controlLine)?.threadOnly, "#슬러그 대조군").toBe(false)
    // 업무방 분리 2 · 3단계 — 업무 글은 업무방(TASK, id = 업무 id)에 저장되고 전사방에는 저장되지 않는다
    const room = await prisma.chatRoom.findUnique({ where: { id: task.id }, select: { kind: true, members: { select: { userId: true, via: true } } } })
    expect(room?.kind, "업무방").toBe("TASK")
    expect(room?.members.map((m) => m.via).sort(), "참여자 = 지시 · 담당").toEqual(["ASSIGNEE", "INSTRUCTOR"])
    expect(byText(instruction)?.roomId, "지시 원문은 업무방").toBe(task.id)
    expect(rows.find((r) => r.kind === "TASK_CREATED")?.roomId, "업무 카드는 업무방").toBe(task.id)
    expect(byText(threadLine)?.roomId, "post_message(task)는 업무방").toBe(task.id)
    expect(byText(controlLine)?.roomId, "#슬러그 대조군은 전사방").toBe(COMPANY)

    await login(page, WHO)
    // 전사방 API 목록 — 업무방 글은 없고, #슬러그 글은 있다
    const company = await companyIds(page.request)
    for (const t of [instruction, threadLine]) expect(company).not.toContain(byText(t)!.id)
    expect(company).not.toContain(rows.find((r) => r.kind === "TASK_CREATED")!.id)
    expect(company).toContain(byText(controlLine)!.id)
    // 업무방 — 모두 있다
    const inTask = await companyIds(page.request, task.id)
    for (const r of rows) expect(inTask).toContain(r.id)

    // 전사방 첫 화면(서버에서 그린 첫 페이지) — 업무방 글이 없고 #슬러그 글은 있다
    await page.goto(`/chat/${COMPANY}`)
    await expect(page.getByText(controlLine).first()).toBeVisible({ timeout: 15_000 })
    const html = await (await page.request.get(`/chat/${COMPANY}`)).text()
    expect(html).toContain(controlLine)
    expect(html).not.toContain(threadLine)
    expect(html).not.toContain(instruction)
  })

  test("화면 업무방 입력창(POST /api/chat/messages + taskId) 글도 업무방에 저장되고, 옛 글과 한 스레드로 읽힌다", async ({ page }) => {
    expect(taskId, "앞 시험이 만든 업무").not.toBe("")
    await login(page, ASSIGNEE)
    const line = `화면 업무방 글 ${stamp}`
    const res = await page.request.post("/api/chat/messages", { data: { roomId: COMPANY, taskId, content: line } })
    expect(res.status()).toBe(201)
    const { id } = (await res.json()) as { id: string }
    const row = await prisma.chatMessage.findUniqueOrThrow({ where: { id }, select: { roomId: true, threadOnly: true } })
    expect(row).toEqual({ roomId: taskId, threadOnly: true })
    // 옛 업무 글(전사방에 taskId 로 남은 글)과 한 스레드
    const old = await prisma.chatMessage.findFirstOrThrow({ where: { taskId, roomId: COMPANY }, select: { id: true } })
    const thread = await companyIds(page.request, taskId)
    expect(thread).toEqual(expect.arrayContaining([id, old.id]))
    expect(await companyIds(page.request)).not.toContain(id)
  })
})
