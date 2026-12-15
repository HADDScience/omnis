import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"

/**
 * 글마다 처리의 카톡 원천(2026-12-15) — 크론과 같은 길(collectKakaoBacklog)을 로컬 DB 에서, 모델만 가짜(tests/feature/_collect-run.ts).
 * 지키는 것:
 * - 이식 글(sourceId kakao:)만, 글 시각 순서대로 하나씩 — 사람이 쓴 글은 고르지 않는다
 * - OMNIS_COLLECT 가 on 이어도 dry, 제안을 만들지 않는다. 실행 기록은 collect-kakao-<글 id>, 원천 kakao
 * - 본 글(seen)을 남기지 않는다(새벽 분류가 카톡 글을 계속 받게). 표본에 제목 · 인용이 없다
 * - 비교 칸: 이식의 업무 카드 id 와 수집 판정을 나란히
 * - 두 번 돌려도 · 같은 때 두 번 돌려도 한 글에 한 줄. 스위치 off 면 아무것도 하지 않는다
 */
test.describe("글마다 처리 — 카톡 원천", () => {
  const tag = randomUUID().slice(0, 8)
  const ids: Record<string, string> = {}
  let taskId = ""

  const helper = (...args: string[]) => {
    const out = execFileSync("npx", ["tsx", "tests/feature/_collect-run.ts", ...args], { encoding: "utf8", env: process.env })
    return JSON.parse(out.trim().split("\n").at(-1)!) as { outs: { skipped: string | null; done: number; skippedNow: Record<string, number>; left: number }[] }
  }
  const cleanState = () => prisma.activityLog.deleteMany({ where: { id: { in: ["collect.kakao.state", "collect.kakao.lock"] } } })

  test.beforeAll(async () => {
    const [room, author, task] = await Promise.all([
      prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
      prisma.task.findFirstOrThrow({ select: { id: true } }),
    ])
    taskId = task.id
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
    await mk("short", "네네", 25 * 60_000)
    await mk("human", `사람이 옴니스에서 쓴 글입니다 시험 포럼 ${tag}`, 15 * 60_000, false)
    await cleanState()
  })

  test.afterAll(async () => {
    await prisma.activityLog.deleteMany({ where: { id: { in: Object.values(ids).flatMap((id) => [`collect-kakao-${id}`, `collect-${id}`]) } } })
    await cleanState()
    await prisma.chatMessage.deleteMany({ where: { id: { in: Object.values(ids) } } })
    await prisma.$disconnect()
  })

  test("스위치 off 면 아무것도 하지 않는다", async () => {
    expect(helper("kakao", "--tag", tag, "--kakao", "off").outs[0].skipped).toBe("off")
    expect(helper("kakao", "--tag", tag, "--mode", "off").outs[0].skipped).toBe("off")
    expect(await prisma.activityLog.count({ where: { id: { startsWith: "collect-kakao-" }, createdAt: { gte: new Date(Date.now() - 60_000) } } })).toBe(0)
  })

  test("이식 글만 시간 순서로, on 이어도 dry · seen 없음 · 비교 칸 · 내용 없음", async () => {
    const r = helper("kakao", "--tag", tag, "--mode", "on").outs[0]
    expect(r.skipped).toBeNull()
    const logs = await prisma.activityLog.findMany({ where: { id: { in: Object.values(ids).map((id) => `collect-kakao-${id}`) } }, orderBy: { createdAt: "asc" } })
    // 짧은 글(맥락이 없으면 단계 A 가 거른다)은 기록 없이, 사람이 쓴 글은 고르지 않는다
    expect(logs.map((l) => l.id)).toEqual([`collect-kakao-${ids.first}`, `collect-kakao-${ids.second}`].filter((id) => logs.some((l) => l.id === id)))
    expect(logs.map((l) => l.id)).toContain(`collect-kakao-${ids.first}`)
    expect(logs.map((l) => l.id)).not.toContain(`collect-kakao-${ids.human}`)
    expect(await prisma.activityLog.count({ where: { id: `collect-${ids.human}` } })).toBe(0)
    for (const l of logs) {
      expect(l.entityId).toBe("dry")
      expect(l.title).toMatch(/^카톡 dry · /)
      const m = l.metadata as { source: string; seen: string[]; applied: unknown; compare: { importTaskId: string | null; collectTaskId: null; taskGiven: boolean } }
      expect(m.source).toBe("kakao")
      expect(m.seen).toEqual([])
      expect(m.applied).toBeNull()
      expect(m.compare.collectTaskId).toBeNull()
      expect(JSON.stringify(l)).not.toContain(tag)
    }
    const second = logs.find((l) => l.id === `collect-kakao-${ids.second}`)
    if (second) expect((second.metadata as { compare: { importTaskId: string; taskGiven: boolean } }).compare).toMatchObject({ importTaskId: taskId, taskGiven: true })
    // 앞 글이 먼저 — 실행 기록이 글 시각 순서로 생긴다
    if (second) expect(logs[0].id).toBe(`collect-kakao-${ids.first}`)
    // 제안 · 근거를 만들지 않는다
    expect(await prisma.evidence.count({ where: { sourceId: { in: Object.values(ids) } } })).toBe(0)
  })

  test("다시 돌려도 · 같은 때 두 번 돌려도 한 글에 한 줄", async () => {
    const before = await prisma.activityLog.count({ where: { id: { in: Object.values(ids).map((id) => `collect-kakao-${id}`) } } })
    const again = helper("kakao", "--tag", tag, "--times", "2").outs
    expect(again.reduce((n, o) => n + o.done, 0)).toBe(0)
    expect(await prisma.activityLog.count({ where: { id: { in: Object.values(ids).map((id) => `collect-kakao-${id}`) } } })).toBe(before)
    expect(await prisma.activityLog.count({ where: { id: "collect.kakao.lock" } })).toBe(0)
  })
})
