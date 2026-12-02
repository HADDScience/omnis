import "dotenv/config"
import { test, expect } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { prisma } from "../../lib/db"
import { login } from "./_setup"

/**
 * AI 제안 통합 목록(옴니스 코어 P7) — 연혁 후보와 지식 카드 갱신을 한 화면(/proposals)에서 판단한다.
 * AI 를 부르지 않는다: 제안 · 근거는 시험이 직접 넣는다(추출 품질은 scripts/verify-record-proposals.ts 와 실측 보고서가 맡는다).
 * CI 는 objects:sync 로 유형 행(record · card)을 넣은 뒤 돈다 — Proposal.typeKey 가 유형 행을 가리킨다.
 */
test.describe("AI 제안 통합 목록", { tag: "@archive" }, () => {
  const tag = randomUUID().slice(0, 8)
  const secretTitle = `시험 협력사 업무협약 ${tag}`
  const plainTitle = `시험 포럼 참석 ${tag}`
  const cardTitle = `시험 지식 카드 ${tag}`
  const quote = `협약식을 마쳤습니다 ${tag}`
  const ids: string[] = []
  let messageId = ""

  test.beforeAll(async () => {
    const [room, author, category, version] = await Promise.all([
      prisma.chatRoom.findFirstOrThrow({ where: { kind: "COMPANY" }, select: { id: true } }),
      prisma.user.findFirstOrThrow({ where: { name: "팀장" }, select: { id: true } }),
      prisma.omnisCategory.findFirstOrThrow({ orderBy: { sortOrder: "asc" }, select: { id: true } }),
      prisma.objectType.findMany({ where: { key: { in: ["record", "card"] } }, select: { key: true, version: true } }),
    ])
    const v = Object.fromEntries(version.map((t) => [t.key, t.version]))
    const msg = await prisma.chatMessage.create({ data: { roomId: room.id, authorId: author.id, content: `오늘 ${quote}. 사진 올립니다` } })
    messageId = msg.id
    const evidence = { typeKey: "record", sourceKind: "chat_message", sourceId: msg.id, spanStart: 3, spanEnd: 3 + quote.length, quote, quoteHash: "e2e", visibility: ["internal"] }
    const base = { op: "create", reason: "e2e", confidence: 0.9, trigger: "e2e", visibility: ["internal"] }
    const record = (title: string, kind: string, grade: string, confidential: boolean, day: string) => {
      const payload = { title, kind, grade, confidential, starts_on: day, period_raw: null, organizer: null }
      return prisma.proposal.create({
        data: { ...base, typeKey: "record", title, payload, original: payload, schemaVersion: v.record, autoGroup: `kind=${kind};grade=${grade}`, evidence: { create: [evidence] } },
      })
    }
    const a = await record(secretTitle, "milestone", "major", true, "2026-08-18")
    const b = await record(plainTitle, "forum", "general", false, "2026-08-17")
    const cardPayload = { title: cardTitle, category: category.id, content: { sections: [{ id: "s1", type: "text", title: "정리", body: `시험 본문 ${tag}` }] }, source_refs: [] }
    const c = await prisma.proposal.create({
      data: { ...base, typeKey: "card", title: cardTitle, payload: cardPayload, original: cardPayload, schemaVersion: v.card, autoGroup: "", evidence: { create: [{ ...evidence, typeKey: "card" }] } },
    })
    ids.push(a.id, b.id, c.id)
  })

  test.afterAll(async () => {
    const rows = await prisma.proposal.findMany({ where: { id: { in: ids } }, select: { typeKey: true, objectId: true } })
    await prisma.evidence.deleteMany({ where: { proposalId: { in: ids } } })
    await prisma.proposal.deleteMany({ where: { id: { in: ids } } })
    const recordIds = rows.filter((r) => r.typeKey === "record" && r.objectId).map((r) => r.objectId!)
    const cardIds = rows.filter((r) => r.typeKey === "card" && r.objectId).map((r) => r.objectId!)
    await prisma.companyRecord.deleteMany({ where: { id: { in: recordIds } } })
    await prisma.omnisCard.deleteMany({ where: { id: { in: cardIds } } })
    await prisma.chatMessage.deleteMany({ where: { id: messageId } })
    await prisma.$disconnect()
  })

  // 지키는 것: AI 가 올린 연혁 후보를 사람이 채택 · 거절하고, 대외비는 대외비로 남고, 근거 인용이 보인다
  test("연혁 — 대외비 후보를 채택하면 [내부용·대외비] · INTERNAL 로 들어가고, 다른 후보는 거절된다", async ({ page }) => {
    await login(page, "팀장")
    // 옛 주소는 통합 목록의 연혁으로 간다
    await page.goto("/omnis/proposals?tab=records")
    await expect(page).toHaveURL(/\/proposals\?type=record$/)

    const secret = page.locator("article", { hasText: secretTitle })
    await expect(secret.getByText("대외비", { exact: true })).toBeVisible()
    await expect(secret.getByText("기업현황카드 후보")).toBeVisible()
    await expect(secret.getByText(quote)).toBeVisible()
    await secret.getByRole("button", { name: "채택", exact: true }).click()
    await expect(page.getByText("연혁에 넣었습니다")).toBeVisible()

    const plain = page.locator("article", { hasText: plainTitle })
    await plain.getByRole("button", { name: "거절" }).click()
    await expect(page.getByText("제외했습니다")).toBeVisible()

    const accepted = await prisma.proposal.findUniqueOrThrow({ where: { id: ids[0] } })
    expect(accepted.status).toBe("accepted")
    expect(accepted.edited).toBe(false)
    const record = await prisma.companyRecord.findUniqueOrThrow({ where: { id: accepted.objectId! } })
    expect(record.title).toBe(`[내부용·대외비] ${secretTitle}`)
    expect(record.visibility).toBe("INTERNAL")
    expect(record.category).toBe("주요")
    // 근거가 채택된 연혁을 가리킨다
    expect((await prisma.evidence.findFirstOrThrow({ where: { proposalId: ids[0] } })).objectId).toBe(record.id)

    const rejected = await prisma.proposal.findUniqueOrThrow({ where: { id: ids[1] } })
    expect(rejected.status).toBe("rejected")
    expect(rejected.objectId).toBeNull()

    // 연혁 화면에 대외비 표시가 붙는다
    await page.goto(`/omnis/records?q=${encodeURIComponent(tag)}`)
    await expect(page.locator(`#rec-${record.id}`).getByText("대외비", { exact: true })).toBeVisible()
  })

  // 지키는 것: 카드 제안을 채택하면 카드가 생기고, 처리한 것에서 되돌리면 그 카드가 지워진다
  test("카드 — 새 카드 제안을 채택하고, 처리한 것에서 되돌린다", async ({ page }) => {
    await login(page, "팀장")
    await page.goto("/proposals?type=card")
    const row = page.locator("article", { hasText: cardTitle })
    await expect(row.getByText(`시험 본문 ${tag}`)).toBeVisible()
    await row.getByRole("button", { name: "채택", exact: true }).click()
    await expect(page.getByText("카드에 반영했습니다")).toBeVisible()

    const accepted = await prisma.proposal.findUniqueOrThrow({ where: { id: ids[2] } })
    expect(accepted.status).toBe("accepted")
    const card = await prisma.omnisCard.findUniqueOrThrow({ where: { id: accepted.objectId! } })
    expect(card.title).toBe(cardTitle)

    await page.getByRole("button", { name: "처리한 것" }).click()
    await expect(page).toHaveURL(/status=decided/)
    const done = page.locator("article", { hasText: cardTitle })
    await expect(done.getByText(/채택/)).toBeVisible()
    await done.getByRole("button", { name: "되돌리기" }).click()
    await expect(page.getByText("되돌렸습니다")).toBeVisible()

    const reverted = await prisma.proposal.findUniqueOrThrow({ where: { id: ids[2] } })
    expect(reverted.revertedAt).not.toBeNull()
    expect(await prisma.omnisCard.findUnique({ where: { id: card.id } })).toBeNull()
  })
})
