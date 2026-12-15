import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"

/**
 * 밀린 글 처리(2026-12-15) — 카톡 이식으로 한꺼번에 들어온 전사방 글이 사람이 쓴 글과 같은 진입점(collectMessage)을 탄다.
 * 크론과 같은 길(collectBacklog)을 로컬 DB 에서, 모델만 가짜(tests/feature/_collect-run.ts).
 * 지키는 것:
 * - 기록 없는 글을 글 시각 순서대로 하나씩. 실행 기록은 채팅과 같은 collect-<글 id>, 이식 글은 꼬리표 imported: "kakao"
 * - dry 동안 이식 글은 본 글(seen)을 남기지 않는다(새벽 분류 · 이식 구조화가 그대로 받게). 사람이 쓴 글은 지금처럼 남긴다
 * - 비교 칸: 이식의 업무 카드 id 와 수집 판정을 나란히, 글 내용 없이
 * - 두 번 돌려도 · 같은 때 두 번 돌려도 한 글에 한 줄. 꺼져 있으면 아무것도 하지 않는다
 */
test.describe("글마다 처리 — 밀린 글(카톡 이식)", () => {
  const tag = randomUUID().slice(0, 8)
  const ids: Record<string, string> = {}
  let taskId = ""

  const helper = (...args: string[]) => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_collect-run.ts", ...args], { encoding: "utf8", env: process.env })
    return JSON.parse(out.trim().split("\n").at(-1)!) as { outs: { skipped: string | null; done: number; imported: number; skippedNow: Record<string, number>; left: number }[] }
  }
  const run = (...extra: string[]) => helper("backlog", "--tag", tag, "--ids", Object.values(ids).join(","), ...extra)
  const runIds = () => Object.values(ids).map((id) => `collect-${id}`)
  let roomId = ""
  const cleanState = () => prisma.activityLog.deleteMany({ where: { id: { in: [`collect.order.state.${roomId}`, `collect.order.lock.${roomId}`] } } })

  test.beforeAll(async () => {
    const [room, author, task] = await Promise.all([
      prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
      prisma.task.findFirstOrThrow({ select: { id: true } }),
    ])
    taskId = task.id
    roomId = room.id
    const now = Date.now()
    const mk = async (k: string, content: string, ago: number, kakao = true, withTask = false) =>
      (ids[k] = (
        await prisma.chatMessage.create({
          data: { roomId: room.id, authorId: author.id, content, createdAt: new Date(now - ago), ...(kakao ? { sourceId: `kakao:e2e-${tag}-${k}` } : {}), ...(withTask ? { taskId } : {}) },
          select: { id: true },
        })
      ).id)
    // 늦게 만든 글이 앞 시각 — 고르기는 글 시각 순서
    await mk("second", `시험 포럼 발표 자료는 금요일까지 올리겠습니다 ${tag}`, 20 * 60_000, true, true)
    await mk("first", `내일 시험 포럼에 참석하기로 했습니다 일정 공유드립니다 ${tag}`, 30 * 60_000)
    await mk("human", `사람이 옴니스에서 쓴 글인데 응답 뒤 처리를 놓쳤습니다 시험 포럼 ${tag}`, 15 * 60_000, false)
    await cleanState()
  })

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { id: { in: runIds() } } })
    await cleanState()
    await prisma.chatMessage.deleteMany({ where: { id: { in: Object.values(ids) } } })
    await prisma.$disconnect()
  })

  test("꺼져 있으면 아무것도 하지 않는다", async () => {
    expect(run("--mode", "off").outs[0].skipped).toBe("off")
    expect(await prisma.activityLog.count({ where: { id: { in: runIds() } } })).toBe(0)
  })

  test("기록 없는 글을 시간 순서로 — 같은 실행 기록 · 이식 꼬리표 · 비교 칸 · seen", async () => {
    const r = run().outs[0]
    expect(r.skipped).toBeNull()
    expect(r.done).toBe(3)
    expect(r.imported).toBe(2)
    const logs = await prisma.activityLog.findMany({ where: { id: { in: runIds() } }, orderBy: { createdAt: "asc" } })
    expect(logs.map((l) => l.id)).toEqual([`collect-${ids.first}`, `collect-${ids.second}`, `collect-${ids.human}`])
    for (const l of logs) {
      expect(l.entityId).toBe("dry")
      expect(l.title).toMatch(/^글마다 dry · /)
    }
    const meta = (k: string) => logs.find((l) => l.id === `collect-${ids[k]}`)!.metadata as { imported?: string; seen: string[]; compare?: { importTaskId: string | null; collectTaskId: null; taskGiven: boolean } }
    // 이식 글 — 꼬리표 · 비교 칸, 본 글(seen)을 남기지 않는다
    expect(meta("first").imported).toBe("kakao")
    expect(meta("first").seen).toEqual([])
    expect(meta("first").compare).toMatchObject({ importTaskId: null, taskGiven: false, collectTaskId: null })
    expect(meta("second").compare).toMatchObject({ importTaskId: taskId, taskGiven: true, collectTaskId: null })
    expect(JSON.stringify(meta("second").compare)).not.toContain(tag)
    // 사람이 쓴 글 — 지금과 같다(꼬리표 · 비교 칸 없음, seen 남김)
    expect(meta("human").imported).toBeUndefined()
    expect(meta("human").compare).toBeUndefined()
    expect(meta("human").seen).toEqual([ids.human])
    // dry — 제안 · 근거를 만들지 않는다
    expect(await prisma.evidence.count({ where: { sourceId: { in: Object.values(ids) } } })).toBe(0)
  })

  test("다시 돌려도 · 같은 때 두 번 돌려도 한 글에 한 줄", async () => {
    const again = run("--times", "2").outs
    expect(again.reduce((n, o) => n + o.done, 0)).toBe(0)
    expect(await prisma.activityLog.count({ where: { id: { in: runIds() } } })).toBe(3)
    expect(await prisma.activityLog.count({ where: { id: `collect.order.lock.${roomId}` } })).toBe(0)
  })

  test("OMNIS_COLLECT 가 on 이어도 이식 글은 dry — 제안 · 근거를 만들지 않는다", async () => {
    const room = await prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } })
    const author = await prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } })
    ids.onMode = (
      await prisma.chatMessage.create({
        data: { roomId: room.id, authorId: author.id, content: `다음 주 시험 포럼에도 참석해 발표합니다 ${tag}`, createdAt: new Date(Date.now() - 10 * 60_000), sourceId: `kakao:e2e-${tag}-on` },
        select: { id: true },
      })
    ).id
    const r = helper("backlog", "--tag", tag, "--ids", ids.onMode, "--mode", "on").outs[0]
    expect(r.done).toBe(1)
    const log = await prisma.activityLog.findUniqueOrThrow({ where: { id: `collect-${ids.onMode}` } })
    expect(log.entityId).toBe("dry")
    expect((log.metadata as { applied: unknown }).applied).toBeNull()
    expect(await prisma.evidence.count({ where: { sourceId: ids.onMode } })).toBe(0)
  })
  test("방 차례 — 몰려 들어와 같은 때 여러 번 불러도 한 실행이 글 시각 순서대로 하나씩", async () => {
    const author = await prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } })
    const now = Date.now()
    const burst: string[] = []
    // 늦게 만든 글이 앞 시각 — 3분 사이에 다섯 글이 몰렸다
    for (const [k, ago] of [["b3", 60_000], ["b1", 180_000], ["b5", 10_000], ["b2", 120_000], ["b4", 30_000]] as const) {
      ids[k] = (
        await prisma.chatMessage.create({
          data: { roomId, authorId: author.id, content: `시험 포럼 준비 ${k} 공유드립니다 ${tag}`, createdAt: new Date(now - ago), sourceId: `kakao:e2e-${tag}-${k}` },
          select: { id: true },
        })
      ).id
      burst.push(ids[k])
    }
    const outs = (JSON.parse(
      execFileSync("npx", ["tsx", "tests/feature/_collect-run.ts", "room", "--tag", tag, "--room", roomId, "--ids", burst.join(","), "--times", "3", "--delay", "300"], { encoding: "utf8", env: process.env }).trim().split("\n").at(-1)!
    ) as { outs: { skipped: string | null; done: number; order: string[] }[] }).outs
    const worked = outs.filter((o) => o.done > 0)
    expect(worked.length).toBe(1)
    expect(outs.filter((o) => o.skipped === "다른 실행이 도는 중").length).toBe(2)
    expect(worked[0].order).toEqual([ids.b1, ids.b2, ids.b3, ids.b4, ids.b5])
    // 실행 기록도 그 순서로 — 뒤 글은 앞 글이 처리된 뒤에 앞 글을 맥락으로 본다
    const logs = await prisma.activityLog.findMany({ where: { id: { in: burst.map((id) => `collect-${id}`) } }, orderBy: { createdAt: "asc" }, select: { id: true, metadata: true } })
    expect(logs.map((l) => l.id)).toEqual(["b1", "b2", "b3", "b4", "b5"].map((k) => `collect-${ids[k]}`))
    expect(((logs[4].metadata as { context?: string[] }).context ?? []).length).toBeGreaterThan(0)
    expect(await prisma.activityLog.count({ where: { id: `collect.order.lock.${roomId}` } })).toBe(0)
  })
})
