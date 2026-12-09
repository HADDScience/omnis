/**
 * 회의록(M1, components/chat/meeting-note-sheet.tsx · app/api/meeting-notes) — 채팅 ＋ 메뉴 「회의록」 으로 한 단계씩 적고,
 * 올리면 그 방의 글 한 개가 된다. 사진 · 파일은 그 글의 첨부, 회의록 구조는 MeetingNote 한 행이고 공개 범위는 방을 따른다.
 * 데모 빌드에는 파일 저장이 없어 메뉴가 없다 — 가짜 NAS 를 띄운 시험 빌드(NEXT_PUBLIC_E2E_ATTACH)에서만 열린다.
 * E2E_SHOTS_DIR 를 주면 PC · 폰 시트 화면을 거기에 남긴다(보고용).
 */
import { randomUUID } from "node:crypto"
import path from "node:path"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"
import { openMeetingNote } from "./_actions"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL) — 시험 빌드가 아니면 메뉴가 없다")

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const SHOTS = process.env.E2E_SHOTS_DIR
/** 시트 화면 — 시험 결과에 붙인다(CI 판정용 보고서에 남는다). E2E_SHOTS_DIR 를 주면 파일로도 남긴다 */
const shot = async (page: Page, name: string) => {
  const body = await page.screenshot(SHOTS ? { path: path.join(SHOTS, name) } : {})
  await test.info().attach(name, { body, contentType: "image/png" })
}
const png = (name: string) => ({ name, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64") })

test.afterAll(async () => {
  await prisma?.$disconnect()
})

test.describe("회의록 @chat", () => {
  test.describe.configure({ mode: "serial" })
  const groupId = randomUUID()

  test.beforeAll(async () => {
    const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
    const a = await prisma.user.findFirstOrThrow({ where: { name: "사원1" } })
    await prisma.chatRoom.create({ data: { id: groupId, name: "회의록 시험방", kind: "GROUP", createdById: me.id, lastMessageAt: new Date(), members: { create: [{ userId: me.id }, { userId: a.id }] } } })
    const at = new Date(Date.now() - 60_000)
    await prisma.chatMessage.create({ data: { roomId: groupId, authorId: a.id, content: "회의 정리 부탁해요", createdAt: at, changedAt: at } })
  })

  // 지키는 것: 전사방에서 외부 미팅을 한 단계씩 적어 사진과 함께 올리면, 그 방에 회의록 글 한 개가 뜨고 사진은 그 글의 첨부다
  test("전사방 — 외부 미팅을 적어 사진과 함께 올린다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")
    await page.goto("/chat/default-room")
    await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    const title = `ZQ 외부 미팅 ${Date.now()}`

    // 앞의 답이 정해져야 다음 칸이 열린다
    await expect(sheet.getByLabel("제목")).toHaveCount(0)
    await sheet.locator('[data-meeting-kind="external_meeting"]').click()
    await sheet.getByLabel("제목").fill(title)
    await sheet.getByLabel("시작 시각").fill("10:00")
    await sheet.getByLabel("끝 시각").fill("11:30")
    await sheet.getByLabel("장소").fill("본사 회의실")
    await sheet.getByLabel("상대 기관", { exact: true }).fill("시험 기관")
    await sheet.getByLabel("외부 참석자 이름").fill("손님")
    await sheet.getByLabel("외부 참석자 소속").fill("시험 기관")
    await sheet.getByRole("button", { name: "외부 참석자 더하기" }).click()
    await sheet.getByLabel("안건 1", { exact: true }).fill("공동 실험 범위")
    await sheet.getByLabel("안건 1 메모").fill("- 샘플 두 종 먼저\n- 다음 주 재논의")
    await sheet.getByLabel("참고할 점").fill("장비 담당과 먼저 연락")
    await sheet.locator("[data-meeting-photo-input]").setInputFiles(png("현장.png"))
    await expect(sheet.locator('[data-meeting-file="현장.png"]')).toBeVisible({ timeout: 30_000 })

    const preview = sheet.locator("[data-meeting-preview]")
    await expect(preview).toContainText("회의록 · 외부 미팅")
    await expect(preview).toContainText("외부 참석: 손님(시험 기관)")
    await expect(preview).toContainText("- 샘플 두 종 먼저")
    await shot(page, "meeting-sheet-pc.png")
    await preview.scrollIntoViewIfNeeded()
    await shot(page, "meeting-sheet-pc-preview.png")

    await sheet.locator("[data-meeting-post]").click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    const bubble = page.locator("[data-message-id]").filter({ hasText: title })
    await expect(bubble).toBeVisible({ timeout: 30_000 })
    // 말풍선은 맨 글자 — 마크다운 표시가 그대로 보이지 않는다
    await expect(bubble).toContainText(`[회의록 · 외부 미팅] ${title}`)
    await expect(bubble).not.toContainText("**")
    await shot(page, "meeting-posted-pc.png")

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title }, include: { message: { include: { files: true } } } })
    expect(note).toMatchObject({ kind: "external_meeting", roomId: "default-room", visibility: "internal", place: "본사 회의실", orgText: "시험 기관", takeaways: "장비 담당과 먼저 연락" })
    expect(note.attendees).toEqual(expect.arrayContaining([{ name: "손님", affiliation: "시험 기관" }]))
    expect(note.message.files.map((f) => f.name)).toEqual(["현장.png"])
  })

  // 지키는 것: 단톡방에서 쓴 회의록은 그 방 참여자만 보고(공개 범위 room:<방>), 첨부도 그 방 참여자만 보는 파일이다
  test("단톡방 — 내부 회의를 사람별 안건으로 올리고, 공개 범위는 그 방이다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")
    await page.goto(`/chat/${groupId}`)
    await page.locator("[data-message-id]").getByText("회의 정리 부탁해요", { exact: true }).waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    const title = `ZQ 내부 회의 ${Date.now()}`
    await sheet.locator('[data-meeting-kind="internal"]').click()
    await sheet.getByLabel("제목").fill(title)
    await sheet.locator('[data-meeting-person="사원1"]').click()
    await sheet.getByLabel("안건 1", { exact: true }).fill("리플렛 최종본")
    await sheet.getByRole("group", { name: "안건 1 담당" }).getByRole("button", { name: "사원1" }).click()
    await sheet.locator("[data-meeting-file-input]").setInputFiles({ name: "녹음.m4a", mimeType: "audio/mp4", buffer: Buffer.alloc(2048, 1) })
    await expect(sheet.locator('[data-meeting-file="녹음.m4a"]')).toBeVisible({ timeout: 30_000 })
    await expect(sheet.locator("[data-meeting-preview]")).toContainText("[사원1]")
    await sheet.locator("[data-meeting-post]").click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    await expect(page.locator("[data-message-id]").filter({ hasText: title })).toBeVisible({ timeout: 30_000 })

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title }, include: { message: { include: { files: true } } } })
    const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
    expect(note).toMatchObject({ kind: "internal", roomId: groupId, visibility: `room:${groupId}`, orgText: null, takeaways: null })
    expect(note.message.files).toHaveLength(1)
    expect(note.message.files[0]).toMatchObject({ name: "녹음.m4a", privateToUserId: me.id })
  })
})

test.describe("회의록 폰 @mobile", () => {
  // 지키는 것: 폰에서는 ＋ 시트와 같은 아래 서랍으로 열리고, 화면 폭 안에서 단계를 채워 나갈 수 있다
  test("＋ 시트에서 회의록 서랍을 연다", async ({ page }) => {
    await login(page, "팀장")
    await page.goto("/chat/default-room")
    await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    await sheet.locator('[data-meeting-kind="event"]').tap()
    await expect(sheet.getByLabel("제목")).toHaveValue("행사 · 교육 · 세미나")
    await sheet.getByLabel("안건 1", { exact: true }).fill("세미나 요약")
    await expect(sheet.locator("[data-meeting-preview]")).toBeVisible()
    // 서랍은 화면 아래에 붙고 폭을 넘지 않는다
    const box = (await sheet.boundingBox())!
    expect(Math.round(box.y + box.height)).toBe(844)
    expect(box.width).toBeLessThanOrEqual(390)
    await sheet.locator('[data-meeting-kind="event"]').scrollIntoViewIfNeeded()
    await shot(page, "meeting-sheet-phone.png")
  })
})
