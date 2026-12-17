/**
 * 업무방(업무 스레드)에서 처음 쓴 글은 전사방 화면에 보이지 않는다(2026-12-17, ChatMessage.threadOnly).
 * 업무방 글은 전사방(default-room)에 taskId 를 붙여 저장된다. 예전에는 전사방 목록 · 미리보기 · 안 읽음 · 검색이 같은 글을 함께 읽었다.
 * 지키는 것:
 *  - 업무방 입력창 글(taskId 를 준 글): 전사방 목록 · 검색 · 왼쪽 미리보기 · 안 읽음에 없고, 업무방 목록 · 검색 · 업무방 미리보기에는 있다
 *  - 전사방에서 #슬러그 로 쓴 글: 업무에 이어져도 전사방에 그대로 남는다(대조군)
 */
import { randomUUID } from "node:crypto"
import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { login } from "./_setup"

const COMPANY = "default-room"
test.describe.configure({ mode: "serial" })

type Msg = { id: string; content: string }
type Room = { id: string; key: string; preview: string | null; unread: number }
type Rooms = { company: Room[]; tasks: Room[] }

async function firstTask(page: Page) {
  const data = (await (await page.request.get("/api/tasks")).json()) as { id: string; slug?: string }[] | { tasks: { id: string; slug?: string }[] }
  const tasks = Array.isArray(data) ? data : data.tasks
  const withSlug = tasks.find((t) => t.slug)
  expect(withSlug, "슬러그 있는 업무").toBeTruthy()
  return withSlug as { id: string; slug: string }
}

async function post(req: APIRequestContext, body: Record<string, unknown>) {
  const res = await req.post("/api/chat/messages", { data: { roomId: COMPANY, ...body } })
  expect(res.status(), await res.text()).toBe(201)
  return (await res.json()) as Msg
}

const messages = async (req: APIRequestContext, taskId?: string) => {
  const qs = new URLSearchParams({ roomId: COMPANY, ...(taskId ? { taskId } : {}) })
  const res = await req.get(`/api/chat/messages?${qs}`)
  expect(res.ok()).toBe(true)
  const data = (await res.json()) as Msg[] | { messages: Msg[] }
  return (Array.isArray(data) ? data : data.messages).map((m) => m.id)
}

const search = async (req: APIRequestContext, q: string, taskId?: string) => {
  const qs = new URLSearchParams({ roomId: COMPANY, q, ...(taskId ? { taskId } : {}) })
  const res = await req.get(`/api/chat/search?${qs}`)
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { results: { id: string }[]; total: number | null })
}

const rooms = async (req: APIRequestContext) => (await (await req.get("/api/chat/rooms")).json()) as Rooms

test("업무방에서 쓴 글은 전사방 목록 · 검색 · 미리보기 · 안 읽음에 없고 업무방에는 있다", async ({ page, browser }) => {
  await login(page, "팀장")
  const task = await firstTask(page)

  // 받는 사람 — 안 읽음 기준 시각을 먼저 만든다(처음 목록을 여는 순간이 기준이다)
  const ctx = await browser.newContext()
  const reader = await ctx.newPage()
  await login(reader, "사원1")
  const before = await rooms(reader.request)
  const companyUnread0 = before.company.find((r) => r.id === COMPANY)?.unread ?? 0

  const mark = `업무방-${randomUUID().slice(0, 8)}`
  const thread = await post(page.request, { content: `${mark} 업무방에서 쓴 글`, taskId: task.id })
  const control = await post(page.request, { content: `#${task.slug} ${mark} 전사방에서 이은 글` })

  // 전사방 화면 — 업무방 글은 없고, #슬러그 글은 있다
  const company = await messages(page.request)
  expect(company).not.toContain(thread.id)
  expect(company).toContain(control.id)
  // 업무방 — 둘 다 그 업무 글이다
  const inTask = await messages(page.request, task.id)
  expect(inTask).toContain(thread.id)
  expect(inTask).toContain(control.id)

  // 검색 — 전사방 검색은 업무방 글을 빼고, 업무방 검색은 찾는다
  const s1 = await search(page.request, mark)
  expect(s1.results.map((r) => r.id)).not.toContain(thread.id)
  expect(s1.results.map((r) => r.id)).toContain(control.id)
  expect(s1.total).toBe(1)
  const s2 = await search(page.request, mark, task.id)
  expect(s2.results.map((r) => r.id)).toEqual(expect.arrayContaining([thread.id, control.id]))

  // 마지막에 업무방 글을 하나 더 — 전사방 미리보기는 #슬러그 글에 머물고, 업무방 미리보기는 새 글이다
  const last = await post(page.request, { content: `${mark} 업무방 마지막 글`, taskId: task.id })
  await expect.poll(async () => {
    const r = await rooms(reader.request)
    const c = r.company.find((x) => x.id === COMPANY)
    return { companyPreview: c?.preview?.includes("전사방에서 이은 글") ?? false, companyUnread: (c?.unread ?? 0) - companyUnread0 }
  }, { timeout: 15_000 }).toEqual({ companyPreview: true, companyUnread: 1 })
  // 업무방 쪽은 목록 미리보기가 방금 글(업무방 목록 상한 밖일 수 있어 있으면 본다)
  const t = (await rooms(reader.request)).tasks.find((x) => x.id === task.id)
  if (t) expect(t.preview ?? "").toContain("업무방 마지막 글")
  expect(last.id).toBeTruthy()
  await ctx.close()
})
