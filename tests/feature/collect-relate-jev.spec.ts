import "dotenv/config"
import { test, expect } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"

/**
 * 옴니스 코어 관계 가리기를 Jev 로(2026-12-14). 실제 분류 코드를 로컬 DB 에서 돌리고 Gemini · Jev 만 가짜로(tests/feature/_collect-relate-run.ts).
 * 지키는 것:
 * - on: Jev 가 고친 것(F1)으로 고르면 앞 대기 제안이 대체되고, 실행 기록 제목에 「Jev 1」, 표본에 engine jev
 * - Jev 가 실패하면 그 건만 Gemini 로 되돌아가 같은 결과. 제목에 「Gemini 되돌림 1」, 표본에 fallback 까닭
 * - dry: Jev · Gemini 판정을 metadata 표본에 나란히(compare), 제안은 만들지 않는다
 * - Jev 비용은 시스템 몫 — AiUsage feature classify.collect · userId 없음 · vendor typesafe
 */
test.describe("관계 가리기 — Jev", () => {
  test.describe.configure({ mode: "serial" })
  const ids: string[] = []
  let room = ""
  let author = ""
  const start = new Date()

  const run = (id: string, tag: string, extra: string[]) =>
    JSON.parse(execFileSync("npx", ["tsx", "tests/feature/_collect-relate-run.ts", "--id", id, "--tag", tag, "--relate", "jev", ...extra], { encoding: "utf8", env: process.env }).trim().split("\n").at(-1)!) as {
      runId: string | null
      skipped: string | null
      outcomes: Record<string, number>
    }
  const post = async (content: string) => {
    const id = (await prisma.chatMessage.create({ data: { roomId: room, authorId: author, content } })).id
    ids.push(id)
    return id
  }
  type Rel = { rel: string; engine?: string; fallback?: string; p?: number; compare?: { jev: { rel: string | null; item: number | null }; gemini: { rel: string | null; item: number | null }; same: boolean } }
  const log = async (id: string) => {
    const l = await prisma.activityLog.findUniqueOrThrow({ where: { id: `collect-${id}` }, select: { title: true, metadata: true } })
    const meta = l.metadata as { samples: { relation?: Rel }[]; relateJev?: { calls: number; fallbacks: number; compared: number; agreed: number } }
    return { title: l.title, rel: meta.samples.find((s) => s.relation)?.relation, jev: meta.relateJev }
  }

  test.beforeAll(async () => {
    const [company, owner] = await Promise.all([
      prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } }),
    ])
    room = company.id
    author = owner.id
  })

  test.afterAll(async () => {
    const ps = await prisma.proposal.findMany({ where: { title: { startsWith: "시험 성과보고회 발표 jev" } }, select: { id: true } })
    await prisma.evidence.deleteMany({ where: { OR: [{ proposalId: { in: ps.map((p) => p.id) } }, { sourceId: { in: ids } }] } })
    await prisma.proposal.updateMany({ where: { id: { in: ps.map((p) => p.id) } }, data: { supersededById: null } })
    await prisma.proposal.deleteMany({ where: { id: { in: ps.map((p) => p.id) } } })
    await prisma.activityLog.deleteMany({ where: { OR: [{ id: { in: ids.map((id) => `collect-${id}`) } }, { entity: "COLLECT", entityId: { in: ids } }] } })
    await prisma.aiUsage.deleteMany({ where: { createdAt: { gte: start }, vendor: "typesafe" } })
    await prisma.chatMessage.deleteMany({ where: { id: { in: ids } } })
    await prisma.$disconnect()
  })

  for (const how of ["ok", "fail"] as const) {
    test(`on · Jev ${how === "ok" ? "성공" : "실패 → Gemini"} — 12/10 → 12/12 는 고침, 앞 제안을 갈아 끼운다`, async () => {
      const tag = `jev${how}${randomUUID().slice(0, 6)}`
      const title = `시험 성과보고회 발표 ${tag}`
      const m1 = await post(`${title} 는 12/10 입니다`)
      expect(run(m1, tag, ["--jev", how]).outcomes.created).toBe(1)
      const m2 = await post(`${title} 가 12/12 로 바뀌었습니다`)
      const r = run(m2, tag, ["--jev", how])
      expect(r.skipped).toBeNull()
      expect(r.outcomes.created).toBe(1)
      const ps = await prisma.proposal.findMany({ where: { title }, orderBy: { createdAt: "asc" }, select: { id: true, supersededById: true } })
      expect(ps).toHaveLength(2)
      expect(ps[0].supersededById).toBe(ps[1].id)

      const l = await log(m2)
      expect(l.rel?.rel).toBe("fix")
      if (how === "ok") {
        expect(l.title).toMatch(/원 · Jev 1$/)
        expect(l.rel?.engine).toBe("jev")
        expect(l.rel?.p).toBe(0.9)
        expect(l.jev).toMatchObject({ calls: 1, fallbacks: 0 })
      } else {
        expect(l.title).toMatch(/원 · Jev 1 \(Gemini 되돌림 1\)$/)
        expect(l.rel).toMatchObject({ engine: "gemini", fallback: "시간 초과" })
        expect(l.jev).toMatchObject({ calls: 1, fallbacks: 1 })
      }
    })
  }

  test("dry — Jev · Gemini 판정을 나란히 남기고 제안은 만들지 않는다. Jev 비용은 시스템 몫", async () => {
    const tag = `jevdry${randomUUID().slice(0, 6)}`
    const title = `시험 성과보고회 발표 ${tag}`
    const m1 = await post(`${title} 는 12/10 입니다`)
    expect(run(m1, tag, []).outcomes.created).toBe(1)
    const before = await prisma.aiUsage.count({ where: { createdAt: { gte: start }, vendor: "typesafe" } })
    const m2 = await post(`${title} 가 12/12 로 바뀌었습니다`)
    const r = run(m2, tag, ["--mode", "dry"])
    expect(r.outcomes.would_create).toBe(1)
    expect(await prisma.proposal.count({ where: { title } })).toBe(1)

    const l = await log(m2)
    expect(l.rel?.engine).toBe("jev")
    expect(l.rel?.compare).toEqual({ jev: { rel: "fix", item: 1, p: 0.9 }, gemini: { rel: "fix", item: 1 }, same: true })
    expect(l.jev).toMatchObject({ calls: 1, compared: 1, agreed: 1 })

    const rows = await prisma.aiUsage.findMany({ where: { createdAt: { gte: start }, vendor: "typesafe" }, orderBy: { createdAt: "desc" }, select: { feature: true, userId: true, model: true, costKrw: true } })
    expect(rows.length).toBe(before + 1)
    expect(rows[0]).toMatchObject({ feature: "classify.collect", userId: null, model: "typesafe-ai/jev-1.14.0" })
    expect(Number(rows[0].costKrw)).toBeGreaterThan(0)
  })
})
