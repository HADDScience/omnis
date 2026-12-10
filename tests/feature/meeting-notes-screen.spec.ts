/**
 * 회의록 화면(/omnis/meetings) — 옴니스 코어 읽기 층(list_objects · get_object 와 같은 권한)으로 목록 · 거르기 · 검색 · 상세 · PDF.
 * 지키는 것: 전사방 회의록은 보이고, 내가 없는 단톡방 회의록은 목록 · 검색 · 상세 · PDF 어디에도 없다(없는 것과 같은 404).
 * 지키는 것: 채팅의 회의록 카드에서도 같은 PDF 를 받는다.
 * 지키는 것: 검색은 겉 글 본문까지 찾는다. PDF 는 한글 글꼴을 통째로 넣은 PDF 다(시스템 글꼴에 기대지 않는다).
 */
import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"
import { PDFDocument, PDFDict, PDFName } from "pdf-lib"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)

test.afterAll(async () => {
  await prisma?.$disconnect()
})

test.describe("회의록 화면 @omnis", () => {
  const stamp = Date.now()
  const word = `ZQ본문${stamp}`
  const shown = { title: `ZQ 산학 미팅 ${stamp}`, id: "" }
  const hidden = { title: `ZQ 비밀 단톡 회의 ${stamp}`, id: "" }
  const groupId = randomUUID()

  test.beforeAll(async () => {
    const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
    const other = await prisma.user.findFirstOrThrow({ where: { name: "사원1" } })
    await prisma.chatRoom.upsert({ where: { id: "default-room" }, update: {}, create: { id: "default-room", name: "전사방", kind: "COMPANY" } })
    await prisma.chatRoom.create({ data: { id: groupId, name: "회의록 화면 시험방", kind: "GROUP", createdById: other.id, lastMessageAt: new Date(), members: { create: [{ userId: other.id }] } } })
    const startsAt = new Date("2026-12-08T06:00:00Z")

    const m1 = await prisma.chatMessage.create({
      data: { roomId: "default-room", authorId: me.id, content: `[회의록 · 외부 미팅] ${shown.title}\n- 일시: 2026.12.08(화) 15:00~16:00\n\n1. 시료 일정\n   - ${word} 다음 주 전달`, changedAt: new Date() },
    })
    await prisma.file.create({ data: { name: `ZQ첨부${stamp}.pdf`, path: `_dev/zq-${stamp}.pdf`, size: 2048, mimeType: "application/pdf", messageId: m1.id } })
    shown.id = (
      await prisma.meetingNote.create({
        data: {
          messageId: m1.id, roomId: "default-room", authorId: me.id, kind: "external_meeting", title: shown.title, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000),
          place: "본사 회의실", orgText: "ZQ대학교", attendees: [{ userId: me.id }, { name: "홍길동", affiliation: "ZQ대학교" }],
          agenda: [{ ownerUserId: null, title: "시료 일정", notes: [`${word} 다음 주 전달`] }], takeaways: "결과 정리", visibility: "internal",
        },
        select: { id: true },
      })
    ).id

    const m2 = await prisma.chatMessage.create({ data: { roomId: groupId, authorId: other.id, content: `[회의록 · 내부 회의] ${hidden.title}\n${word}`, changedAt: new Date() } })
    hidden.id = (
      await prisma.meetingNote.create({
        data: { messageId: m2.id, roomId: groupId, authorId: other.id, kind: "internal", title: hidden.title, startsAt, agenda: [{ title: "비밀 안건", notes: [] }], visibility: `room:${groupId}` },
        select: { id: true },
      })
    ).id
  })

  test("목록 · 검색(본문) · 거르기 · 상세 · PDF, 내가 없는 방의 회의록은 어디에도 없다", async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")

    // 목록 — 틀(거르기 칸)이 있고, 전사방 회의록은 보이고 단톡방 회의록은 없다
    await page.goto("/omnis/meetings", { timeout: 180_000 })
    await expect(page.getByRole("search", { name: "회의록 거르기" })).toBeVisible()
    const list = page.locator("[data-meeting-list]")
    await expect(list.locator(`[data-meeting-row="${shown.id}"]`)).toBeVisible({ timeout: 60_000 })
    const row = list.locator(`[data-meeting-row="${shown.id}"]`)
    await expect(row).toContainText("외부 미팅")
    await expect(row).toContainText("ZQ대학교")
    await expect(row).toContainText("팀장")
    await expect(row.locator("[data-meeting-press]")).toHaveText(/^(—|기사화|안 함|미정)$/)
    await expect(list.locator(`[data-meeting-row="${hidden.id}"]`)).toHaveCount(0)

    // 검색 — 제목에 없고 겉 글 본문에만 있는 말로 찾는다. 단톡방 글에도 같은 말이 있지만 나오지 않는다
    await page.getByLabel("회의록 검색").fill(word)
    await page.getByRole("button", { name: "찾기" }).click()
    await page.waitForURL(/q=/)
    await expect(list.locator("[data-meeting-row]")).toHaveCount(1)
    await expect(list.locator(`[data-meeting-row="${shown.id}"]`)).toBeVisible()

    // 거르기 — 종류를 내부 회의로 바꾸면 없다
    await page.getByLabel("종류").selectOption("internal")
    await page.getByRole("button", { name: "찾기" }).click()
    await page.waitForURL(/kind=internal/)
    await expect(page.getByText("조건에 맞는 회의록이 없습니다.")).toBeVisible()

    // 상세 — 칸 값 · 원래 글 · 첨부
    await page.goto(`/omnis/meetings/${shown.id}`)
    const detail = page.locator(`[data-meeting-detail="${shown.id}"]`)
    await expect(detail).toContainText(shown.title, { timeout: 60_000 })
    await expect(detail).toContainText("본사 회의실")
    await expect(detail).toContainText("홍길동(ZQ대학교)")
    await expect(detail.locator("[data-meeting-message]")).toContainText(word)
    await expect(detail.locator("[data-meeting-file]")).toHaveText(`ZQ첨부${stamp}.pdf`)

    // PDF — 내려받기 · 한글 글꼴 셋을 통째로 넣었다
    const [download] = await Promise.all([page.waitForEvent("download"), detail.locator("[data-meeting-pdf]").click()])
    expect(download.suggestedFilename()).toMatch(/^회의록_2026-12-08_.+\.pdf$/)
    const bytes = await (await import("node:fs/promises")).readFile((await download.path())!)
    const pdf = await PDFDocument.load(bytes)
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1)
    const fonts: string[] = []
    for (const [, obj] of pdf.context.enumerateIndirectObjects())
      if (obj instanceof PDFDict && obj.get(PDFName.of("Type")) === PDFName.of("FontDescriptor") && obj.get(PDFName.of("FontFile2"))) fonts.push(String(obj.get(PDFName.of("FontName"))))
    expect(fonts.length).toBe(3)
    expect(fonts.every((n) => n.includes("NanumSquare"))).toBe(true)

    // 채팅의 회의록 카드에서도 같은 PDF 를 그 자리에서 받는다
    await page.goto("/chat/default-room")
    const card = page.locator(`[data-meeting-card="${shown.id}"]`)
    await expect(card).toBeVisible({ timeout: 60_000 })
    const [fromCard] = await Promise.all([page.waitForEvent("download"), card.locator("[data-meeting-card-pdf]").click()])
    expect(fromCard.suggestedFilename()).toBe(download.suggestedFilename())
    const cardPdf = await PDFDocument.load(await (await import("node:fs/promises")).readFile((await fromCard.path())!))
    expect(cardPdf.getPageCount()).toBe(pdf.getPageCount())

    // 내가 없는 방의 회의록 — 상세 · PDF 모두 없는 것과 같다
    const pdfRes = await page.request.get(`/api/meeting-notes/${hidden.id}/pdf`)
    expect(pdfRes.status()).toBe(404)
    // 화면은 틀을 먼저 흘려보내(loading) 상태 코드가 200 일 수 있다 — 내용이 없는지를 본다
    await page.goto(`/omnis/meetings/${hidden.id}`)
    await expect(page.locator("[data-meeting-detail]")).toHaveCount(0)
    await expect(page.locator("[aria-busy=true]")).toHaveCount(0, { timeout: 60_000 })
    await expect(page.getByText(hidden.title)).toHaveCount(0)
  })
})
