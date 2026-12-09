/**
 * 옴니스 대화방 문맥 — 나눠 보낸 원문이 문맥에서 빠지지 않는다(2026-12-09 운영 신고 재현).
 * 강의 내용을 짧은 글 여럿으로 보낸 뒤 「한꺼번에 정리」 하면, 옛 상한(최근 20개 글)이 앞 글을 빼서 AI 가 「원문이 안 보인다」 고 답했다.
 *
 * 지키는 것
 *  1) 짧은 사용자 글은 개수와 상관없이 모두 실행 문맥(AgentRun.messages)에 들어간다
 *  2) 글자 예산을 넘겨 빠진 사용자 글이 있으면 문맥 맨 앞 안내가 개수 · 시각을 알려 준다
 *  3) read_conversation 도구가 빠진 글의 원문을 DB 에서 다시 읽어 온다
 *
 * 옴니스 실행은 시험 모델(OMNIS_AGENT_FAKE=1, lib/agent/fake-model.ts)이 되받아 답한다 — 실행 열기 · Workflow · 도구는 실제 경로다.
 * 시험 DB 를 직접 읽고 쓰므로 로컬 DB(CI · e2e-local)에서만 돈다. 규칙의 단위 시험: lib/omnis-history.test.ts
 */
import { expect, test } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 읽고 쓴다")

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const stamp = Date.now()
const LONG = 4
const SHORT = 24

/** 서울 시각 「2026-12-09 13:40」 */
function kst(d: Date) {
  const k = new Date(d.getTime() + 9 * 3600_000)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${k.getUTCFullYear()}-${p(k.getUTCMonth() + 1)}-${p(k.getUTCDate())} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`
}

test.describe("옴니스 대화방 문맥 @chat", () => {
  let roomId = ""
  let firstAt = new Date()

  test.beforeAll(async () => {
    const user = await prisma.user.findFirstOrThrow({ where: { name: "팀장" }, select: { id: true } })
    const room = await prisma.chatRoom.create({
      data: { name: `강의 정리 ${stamp}`, kind: "OMNIS_DM", createdById: user.id, lastMessageAt: new Date(), members: { create: { userId: user.id, lastReadAt: new Date() } } },
    })
    roomId = room.id
    // 두 시간 전부터 1분 간격 — 긴 원문 4개(합 48,000자 > 예산 40,000자) 뒤에 짧은 글 24개
    const base = Date.now() - 2 * 3600_000
    firstAt = new Date(base)
    const rows: { roomId: string; authorId: string; content: string; createdAt: Date }[] = []
    for (let i = 0; i < LONG + SHORT; i++) {
      const at = base + i * 60_000
      const content = i < LONG ? `긴 강의 원문 ${i} ${stamp} ${"강".repeat(12_000)}` : `강의 메모 ${i} ${stamp}`
      rows.push({ roomId, authorId: user.id, content, createdAt: new Date(at) })
      rows.push({ roomId, authorId: "system", content: `받았습니다 ${i}`, createdAt: new Date(at + 10_000) })
    }
    await prisma.chatMessage.createMany({ data: rows })
  })

  test.afterAll(async () => {
    await prisma?.$disconnect()
  })

  test("나눠 보낸 글 — 짧은 글은 모두 문맥에, 빠진 긴 글은 안내 · read_conversation 으로", async ({ page }) => {
    // 첫 실행은 에이전트 경로 · Workflow 를 처음 엮느라 dev 서버에서 1분 넘게 걸린다
    test.setTimeout(240_000)
    await login(page, "팀장")
    await page.goto(`/chat/${roomId}`)
    const box = page.locator("[data-composer-pill] textarea").first()
    await expect.poll(() => box.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true)
    const ask = `앞 내용 한꺼번에 정리해 줘 ${stamp} [[read_conversation {"from":"${kst(firstAt)}","limit":10}]]`
    await box.fill(ask)
    await box.press("Enter")
    await expect(page.getByText(`앞 내용 한꺼번에 정리해 줘 ${stamp}`).first()).toBeVisible()

    await expect
      .poll(async () => (await prisma.agentRun.findFirst({ where: { roomId }, select: { status: true } }))?.status, { timeout: 180_000 })
      .toBe("DONE")
    const run = await prisma.agentRun.findFirstOrThrow({ where: { roomId }, select: { messages: true } })
    const msgs = run.messages as { role: string; content: unknown }[]
    const text = (m: { content: unknown }) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))
    const all = msgs.map(text).join("\n")

    // 1) 짧은 글 24개는 모두 문맥에 — 옛 상한(최근 20개 글 = 사용자 글 10개)이면 14개가 빠졌다
    for (let i = LONG; i < LONG + SHORT; i++) expect(all, `강의 메모 ${i}`).toContain(`강의 메모 ${i} ${stamp}`)

    // 2) 맨 앞 안내 — 예산 때문에 빠진 사용자 글 개수 · 시각
    expect(msgs[0].role).toBe("user")
    expect(text(msgs[0])).toContain("대화 문맥 안내")
    expect(text(msgs[0])).toMatch(/사용자가 보낸 앞 글 \d개 \(/)
    expect(text(msgs[0])).toContain(kst(firstAt))
    // 가장 오래된 긴 원문은 문맥에 없다(안내 · 도구 결과 밖)
    const context = msgs.filter((m) => m.role !== "tool").map(text).join("\n")
    expect(context).not.toContain(`긴 강의 원문 0 ${stamp}`)

    // 3) read_conversation 이 그 원문을 DB 에서 다시 읽었다
    const toolResults = msgs.filter((m) => m.role === "tool").map(text).join("\n")
    expect(toolResults).toContain("read_conversation")
    expect(toolResults).toContain(`긴 강의 원문 0 ${stamp}`)
  })
})
