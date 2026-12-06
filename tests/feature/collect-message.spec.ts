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
