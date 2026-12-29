import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

// MCP post_message(task=「참여자만」 업무) 가 업무방이 아니라 전사방에 taskId 없이 올라간 사고(2026-12-28 17:43).
// findTask 는 참여자 범위(prismaAll)로 찾았는데, 다시 읽을 때 기본 클라이언트(공개 업무만)를 써 null 이 되고
// taskId 없이 roomId "default-room" 으로 저장됐다. DB 없이 가짜 prisma 로 길을 끝까지 따라간다.

type Where = Record<string, unknown>
const TASK = { id: "t-mem", slug: "injury-info", name: "산재 인적사항", visibility: "MEMBERS", instructorId: "u1", assignees: [{ userId: "u2" }], status: "IN_PROGRESS" }
let taskGone = false // findTask 뒤에 업무가 읽히지 않는 경우(지워짐 · 권한 바뀜)
let taskReads = 0
const created: { data: Record<string, unknown> }[] = []
class Captured extends Error {}

/** lib/db.ts 의 andPublic 이 붙인 { visibility: "PUBLIC" } 이 AND 에 있는가 */
const demandsPublic = (w: Where) => Array.isArray(w.AND) && w.AND.some((x) => JSON.stringify(x) === '{"visibility":"PUBLIC"}')
function matchTask(w: Where = {}): boolean {
  const s = JSON.stringify(w)
  if (!s.includes(TASK.id) && !s.includes(TASK.slug)) return false
  if (demandsPublic(w)) return false
  // taskVisibleWhere(userId) — 지시자 · 담당자만
  const viewer = s.match(/"instructorId":"([^"]+)"/)?.[1]
  if (viewer && viewer !== TASK.instructorId && !TASK.assignees.some((a) => a.userId === viewer)) return false
  return true
}

const base: Record<string, unknown> = {
  task: {
    findFirst: async (q: { where?: Where }) => { taskReads++; return (taskGone && taskReads > 1) ? null : matchTask(q.where) ? TASK : null },
    findFirstOrThrow: async (q: { where?: Where }) => { if (!matchTask(q.where)) throw new Error("없음"); return TASK },
    findUnique: async (q: { where?: Where }) => (matchTask(q.where) ? TASK : null),
    findMany: async (q: { where?: Where }) => (matchTask(q.where) ? [TASK] : []),
    count: async (q: { where?: Where }) => (matchTask(q.where) ? 1 : 0),
  },
  chatMessage: {
    create: async (q: { data: Record<string, unknown> }) => { created.push(q); throw new Captured("저장 시도") },
    findFirst: async () => null,
  },
}
// 나머지 모델 · 메서드 — 비어 있는 답
const empty = (m: string) => (m.startsWith("findMany") ? [] : m === "count" ? 0 : m.startsWith("find") ? null : {})
const fake = new Proxy(base, {
  get(t, model: string) {
    if (model === "$extends") return extend
    if (model === "then") return undefined
    const real = (t[model] ?? {}) as Record<string, unknown>
    return new Proxy(real, { get: (r, m: string) => r[m] ?? (async () => empty(m)) })
  },
})
// lib/db.ts 의 기본 클라이언트 확장을 그대로 흉내 낸다 — prisma(공개만)와 prismaAll(전부)이 달라야 사고가 재현된다
function extend(ext: { query: { task: Record<string, (a: { args: unknown; query: (x: unknown) => unknown }) => unknown> } }) {
  const hooks = ext.query.task
  const task = (fake as unknown as { task: Record<string, (x: unknown) => unknown> }).task
  const wrapped = new Proxy({}, { get: (_t, m: string) => (args: unknown) => (hooks[m] ? hooks[m]({ args, query: (x) => task[m](x) }) : task[m](args)) })
  return new Proxy(fake, { get: (t, model: string) => (model === "task" ? wrapped : (t as Record<string, unknown>)[model]) })
}
;(globalThis as unknown as { prisma: unknown }).prisma = fake

const caller = (userId: string) => ({ userId, name: userId === "u1" ? "지시자" : "남", role: "MEMBER" as const, ip: null, intern: null })

async function post(userId: string) {
  const { runTool } = await import("@/lib/omnis-mcp")
  created.length = 0
  taskReads = 0
  try {
    return await runTool("post_message", { content: "인적사항 보냅니다", task: TASK.id }, caller(userId) as never)
  } catch (e) {
    if (e instanceof Captured) return { captured: true }
    throw e
  }
}

test("참여자(지시자)가 「참여자만」 업무에 쓰면 그 업무방에 taskId 를 달고 저장한다", async () => {
  taskGone = false
  await post("u1")
  assert.equal(created.length, 1, "저장을 한 번 시도한다")
  assert.equal(created[0].data.roomId, TASK.id, "전사방(default-room)이 아니라 업무방")
  assert.equal(created[0].data.taskId, TASK.id)
})

test("참여자가 아니면 업무를 못 찾고 아무 데도 쓰지 않는다 (거부되어야 하는 경우)", async () => {
  taskGone = false
  const r = await post("u9")
  assert.ok("error" in r && /맞는 업무가 없습니다/.test(String(r.error)), JSON.stringify(r))
  assert.equal(created.length, 0, "전사방에도 쓰지 않는다")
})

test("업무를 찾은 뒤 다시 읽지 못하면 전사방으로 넘기지 않고 오류를 돌려준다 (거부되어야 하는 경우)", async () => {
  taskGone = true
  const r = await post("u1")
  assert.ok("error" in r && /올리지 않았습니다/.test(String(r.error)), JSON.stringify(r))
  assert.equal(created.length, 0)
  taskGone = false
})

test("task 를 받는 MCP 도구는 찾은 업무를 공개 전용 클라이언트로 다시 읽지 않는다", () => {
  const src = readFileSync("lib/omnis-mcp.ts", "utf8")
  // findTask 로 찾은 id 를 prisma.task 로 다시 읽으면 「참여자만」 업무가 null 이 된다
  assert.doesNotMatch(src, /prisma\.task\.find\w*\(\{\s*where: \{ id: (found|p)\.id/)
  assert.equal((src.match(/await taskForCaller\(found\.id, caller\.userId\)/g) ?? []).length, 4, "post_message · upload_file · create_upload_link · update_task")
  assert.match(src, /if \(str\(args\.task\) && !taskId\) return \{ error: TASK_GONE \}/)
  // 앱 AI 미리보기 · 회의록도 부른 사람 범위로 찾는다
  assert.match(readFileSync("lib/agent/tools.ts", "utf8"), /findTask\(s\(args\.task\), \{ includeArchived: [^}]*viewer: ctx\.userId \}\)/)
  assert.match(readFileSync("lib/tools/plan-meeting.ts", "utf8"), /findTask\(str\(args\.task\), \{ viewer: caller\.userId \}\)/)
})

test("create_task 스키마에 visibility(public · members)가 있다", async () => {
  const src = readFileSync("lib/omnis-mcp.ts", "utf8")
  const at = src.indexOf('name: "create_task"')
  const def = src.slice(at, at + 3000)
  assert.match(def, /visibility: \{\s*type: "string",\s*enum: \["public", "members"\]/)
})
