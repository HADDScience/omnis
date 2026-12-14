import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"

/**
 * 옴니스 코어 C2 — 글마다 처리. 실제 코드를 로컬 DB 에서 돌리고 모델만 가짜로 바꾼다(tests/feature/_collect-run.ts — Gemini 를 부르지 않는다).
 * 지키는 것:
 * - 글 하나 → 실행 기록 한 줄. 같은 글을 동시에 다섯 번 처리해도 한 번만
 * - 글마다 처리가 본 글은 새벽 분류가 건너뛴다(seen 공유)
 * - 전사방 공지 + 업무 스레드의 짧은 대답 — 대답만 처리해도 공지가 맥락으로 들어가 사실이 나온다
 */
test.describe("글마다 처리 — 잠금 · seen 공유 · 앞 글 맥락", () => {
  const tag = randomUUID().slice(0, 8)
  const tag2 = randomUUID().slice(0, 8)
  const ids: string[] = []
  let post = ""
  let notice = ""
  let reply = ""
  let since = ""

  const helper = (...args: string[]) => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_collect-run.ts", ...args], { encoding: "utf8", env: process.env })
    return JSON.parse(out.trim().split("\n").at(-1)!)
  }

  test.beforeAll(async () => {
    const [room, author, task] = await Promise.all([
      prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
      prisma.task.findFirstOrThrow({ select: { id: true } }),
    ])
    const now = Date.now()
    since = new Date(now - 5 * 60_000).toISOString()
    notice = (await prisma.chatMessage.create({ data: { roomId: room.id, authorId: author.id, content: `[공지] 시험 포럼 참석 신청 바랍니다 ${tag2}`, createdAt: new Date(now - 60_000) } })).id
    reply = (await prisma.chatMessage.create({ data: { roomId: room.id, authorId: author.id, taskId: task.id, content: `네네 ${tag2}`, createdAt: new Date(now - 30_000) } })).id
    post = (await prisma.chatMessage.create({ data: { roomId: room.id, authorId: author.id, content: `오늘 시험 포럼에 다녀왔습니다 발표도 했습니다 ${tag}` } })).id
    ids.push(notice, reply, post)
  })

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { id: { in: ids.map((id) => `collect-${id}`) } } })
    await prisma.chatMessage.deleteMany({ where: { id: { in: ids } } })
    await prisma.$disconnect()
  })

  test("같은 글을 동시에 다섯 번 처리해도 실행 기록은 한 줄, 새벽 분류는 그 글을 건너뛴다", async () => {
    const r = helper("collect", "--id", post, "--times", "5", "--tag", tag) as { outs: { runId: string | null; skipped: string | null; seen: string[] | null }[] }
    const done = r.outs.filter((o) => o.skipped === null)
    expect(done).toHaveLength(1)
    // 나머지 넷은 잠금(「이미 처리함」)에 걸리거나, 첫 처리가 끝난 뒤라 본 글(seen)로 빠진다 — 어느 쪽이든 다시 처리하지 않는다
    expect(r.outs.filter((o) => o.skipped === "이미 처리함" || o.skipped === "seen")).toHaveLength(4)
    expect(done[0].seen).toEqual([post])

    const logs = await prisma.activityLog.findMany({ where: { id: `collect-${post}` } })
    expect(logs).toHaveLength(1)
    expect(logs[0].title).toMatch(/^글마다 dry · 글 1 → 후보 1 → 제안했을 것 1 · /)
    expect((logs[0].metadata as { trigger: string; messageId: string; seen: string[] }).trigger).toBe("collect")
    expect((logs[0].metadata as { seen: string[] }).seen).toEqual([post])

    // 다시 처리해도 한 줄 그대로
    const again = helper("collect", "--id", post, "--tag", tag) as { outs: { skipped: string }[] }
    expect(again.outs[0].skipped).not.toBeNull()

    const nightly = helper("nightly", "--since", since) as { msgIds: string[]; seen: string[] }
    expect(nightly.msgIds).toContain(post)
    expect(nightly.seen).toContain(post)
  })

  test("짧은 대답 — 전사방 공지가 맥락으로 들어가 사실이 나오고, 본 글은 대답 하나", async () => {
    const r = helper("collect", "--id", reply, "--tag", tag2) as { outs: { skipped: string | null; outcomes: Record<string, number>; context: number; seen: string[] }[] }
    const o = r.outs[0]
    expect(o.skipped).toBeNull()
    expect(o.context).toBeGreaterThan(0)
    expect(o.outcomes.would_create).toBe(1)
    expect(o.seen).toEqual([reply])
    const log = await prisma.activityLog.findUniqueOrThrow({ where: { id: `collect-${reply}` } })
    expect((log.metadata as { context: string[] }).context).toContain(notice)
  })
})

/**
 * 글분류 시스템 한도(2026-12-14 정우창) — 글마다 처리의 비용은 사람 몫이 아니다.
 * 지키는 것:
 * - 모델 비용이 AiUsage feature classify.collect · userId 없음으로 남는다(글쓴이 하루 상한 · 내 사용량에 안 잡힌다). 실행 기록의 원은 그대로
 * - 글쓴이가 하루 상한을 다 써도 글마다 처리는 돈다
 * - 이번 달 글마다 처리 누적이 글분류 시스템 월 상한에 닿으면 건너뛰고(실행 기록 없음), 그 글은 새벽 분류가 받는다
 * 넣은 사용 기록은 시험 끝에 지운다 — 회사 월 누적에 들어가 뒤 시험의 AI 를 막지 않게
 */
test.describe("글마다 처리 — 비용은 시스템 몫 · 시스템 월 상한", () => {
  const tag = randomUUID().slice(0, 8)
  const ids: string[] = []
  const usageIds: string[] = []
  let author = ""
  let since = ""

  const helper = (...args: string[]) => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_collect-run.ts", ...args], { encoding: "utf8", env: process.env })
    return JSON.parse(out.trim().split("\n").at(-1)!)
  }
  const post = async (content: string) => {
    const room = await prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } })
    const id = (await prisma.chatMessage.create({ data: { roomId: room.id, authorId: author, content } })).id
    ids.push(id)
    return id
  }
  const spend = async (data: { feature: string; userId: string | null; costKrw: number }) => {
    const row = await prisma.aiUsage.create({ data: { vendor: "google", model: "e2e", inputTokens: 0, outputTokens: 0, ...data } })
    usageIds.push(row.id)
  }

  test.beforeAll(async () => {
    author = (await prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } })).id
    since = new Date(Date.now() - 60_000).toISOString()
  })

  test.afterAll(async () => {
    await prisma.aiUsage.deleteMany({ where: { OR: [{ id: { in: usageIds } }, { feature: "classify.collect", createdAt: { gte: new Date(since) } }] } })
    await prisma.activityLog.deleteMany({ where: { id: { in: ids.map((id) => `collect-${id}`) } } })
    await prisma.chatMessage.deleteMany({ where: { id: { in: ids } } })
    await prisma.$disconnect()
  })

  test("글쓴이가 하루 상한을 다 써도 처리하고, 비용은 classify.collect · 사람 없음으로 남는다", async () => {
    const limits = helper("limits", "--author", author) as { collect: number; authorDaily: number }
    expect(limits.collect).toBeGreaterThan(0)
    await spend({ feature: "agent", userId: author, costKrw: limits.authorDaily })

    const id = await post(`어제 시험 박람회에 부스를 냈습니다 방문객이 많았습니다 ${tag}`)
    const r = helper("real", "--id", id) as { out: { runId: string | null; skipped: string | null }; usage: { feature: string; userId: string | null; costKrw: number }[] }
    expect(r.out.skipped).toBeNull()
    expect(r.usage.length).toBeGreaterThan(0)
    for (const u of r.usage) {
      expect(u.feature).toBe("classify.collect")
      expect(u.userId).toBeNull()
    }
    // 글쓴이 몫에는 아무것도 더해지지 않았다 — 넣어 둔 한 줄뿐
    const mine = await prisma.aiUsage.findMany({ where: { userId: author, createdAt: { gte: new Date(since) } }, select: { id: true } })
    expect(mine.map((m) => m.id)).toEqual(usageIds)
    // 실행 기록(12/21 dry 보고 원천)에는 비용이 그대로 남는다
    const log = await prisma.activityLog.findUniqueOrThrow({ where: { id: `collect-${id}` } })
    const cost = (log.metadata as { costKrw: { total: number } }).costKrw.total
    expect(cost).toBeCloseTo(r.usage.reduce((a, u) => a + u.costKrw, 0), 3)
  })

  test("이번 달 글마다 처리 누적이 시스템 월 상한에 닿으면 건너뛰고, 그 글은 새벽 분류가 받는다", async () => {
    const limits = helper("limits", "--author", author) as { collect: number; collectUsed: number }
    // 상한 바로 아래 — 아직 돈다
    await spend({ feature: "classify.collect", userId: null, costKrw: Math.max(limits.collect - limits.collectUsed - 1, 0) })
    const before = await post(`시험 협약식을 마쳤습니다 사진 공유합니다 ${tag}a`)
    expect((helper("collect", "--id", before, "--tag", `${tag}a`) as { outs: { skipped: string | null }[] }).outs[0].skipped).toBeNull()

    // 닿았다 — 건너뛴다(거부)
    await spend({ feature: "classify.collect", userId: null, costKrw: 1 })
    const after = await post(`시험 설명회에 다녀왔습니다 자료 받았습니다 ${tag}b`)
    const r = helper("collect", "--id", after, "--tag", `${tag}b`) as { outs: { runId: string | null; skipped: string | null }[] }
    expect(r.outs[0]).toEqual(expect.objectContaining({ runId: null, skipped: "시스템 상한" }))
    expect(await prisma.activityLog.findUnique({ where: { id: `collect-${after}` } })).toBeNull()
    const nightly = helper("nightly", "--since", since) as { msgIds: string[]; seen: string[] }
    expect(nightly.msgIds).toContain(after)
    expect(nightly.seen).not.toContain(after)
  })
})
