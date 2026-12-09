/**
 * 회의록(M1, components/chat/meeting-note-sheet.tsx · app/api/meeting-notes) — 채팅 ＋ 메뉴 「회의록」 으로 한 단계씩 적고,
 * 올리면 그 방의 글 한 개가 된다. 사진 · 파일은 그 글의 첨부, 회의록 구조는 MeetingNote 한 행이고 공개 범위는 방을 따른다.
 * 데모 빌드에는 파일 저장이 없어 메뉴가 없다 — 가짜 NAS 를 띄운 시험 빌드(NEXT_PUBLIC_E2E_ATTACH)에서만 열린다.
 * 시트는 한 단계씩 열린다 — 처음엔 ①만, 마친 단계는 한 줄로 접히고 누르면 다시 펼친다. ① · ④ 는 꼭, ② · ③ · ⑤ 는 건너뛸 수 있다.
 * E2E_SHOTS_DIR 를 주면 PC · 폰 단계별 화면을 거기에 남긴다(보고용).
 */
import { randomUUID } from "node:crypto"
import path from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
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
  // 단계가 열리는 움직임(200ms)을 끝낸 모습으로 찍는다 — 움직이는 중에 찍으면 새 단계가 흐리게 남는다
  const body = await page.screenshot({ animations: "disabled", ...(SHOTS ? { path: path.join(SHOTS, name) } : {}) })
  await test.info().attach(name, { body, contentType: "image/png" })
}
/** 펼쳐진 단계 번호들 — 미리보기는 "preview" */
const openSteps = (sheet: Locator) => sheet.locator("[data-meeting-step]").evaluateAll((els) => els.map((e) => e.getAttribute("data-meeting-step")))
const step = (sheet: Locator, n: number | "preview") => sheet.locator(`[data-meeting-step="${n}"]`)
const folded = (sheet: Locator, n: number) => sheet.locator(`[data-meeting-folded="${n}"]`)
const next = (sheet: Locator, n: number) => step(sheet, n).locator("[data-meeting-next]")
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

  // 지키는 것: 시트는 한 단계씩 열린다 — 처음엔 ①만, 마친 단계는 한 줄 요약으로 접히고 다시 펼쳐 고칠 수 있다. 미리보기 · 올리기는 ④를 마친 뒤에만
  // 지키는 것: 전사방에서 외부 미팅을 사진과 함께 올리면 그 방에 회의록 글 한 개가 뜨고, 사진은 그 글의 첨부다
  test("전사방 — 외부 미팅을 한 단계씩 적어 사진과 함께 올린다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")
    await page.goto("/chat/default-room")
    await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    const title = `ZQ 외부 미팅 ${Date.now()}`
    const post = sheet.locator("[data-meeting-post]")

    // ① 만 보인다
    await expect.poll(() => openSteps(sheet)).toEqual(["1"])
    await expect(post).toHaveCount(0)
    await shot(page, "meeting-step1-pc.png")

    // ① 을 고르면 접히고 ② 가 열린다
    await sheet.locator('[data-meeting-kind="external_meeting"]').click()
    await expect(folded(sheet, 1)).toContainText("외부 미팅")
    await expect.poll(() => openSteps(sheet)).toEqual(["2"])
    await step(sheet, 2).getByLabel("제목").fill(title)
    await sheet.getByLabel("시작 시각").fill("10:00")
    await sheet.getByLabel("끝 시각").fill("11:30")
    await sheet.getByLabel("장소").fill("본사 회의실")
    await sheet.getByLabel("상대 기관", { exact: true }).fill("시험 기관")
    await next(sheet, 2).click()
    await expect(folded(sheet, 2)).toContainText(title)
    await expect.poll(() => openSteps(sheet)).toEqual(["3"])

    await sheet.getByLabel("외부 참석자 이름").fill("손님")
    await sheet.getByLabel("외부 참석자 소속").fill("시험 기관")
    await sheet.getByRole("button", { name: "외부 참석자 더하기" }).click()
    await next(sheet, 3).click()
    await expect(folded(sheet, 3)).toContainText("팀장, 손님")

    // ④ 는 꼭 채운다 — 안건이 없으면 넘어가지 못하고 건너뛰기도 없다
    await expect.poll(() => openSteps(sheet)).toEqual(["4"])
    await expect(next(sheet, 4)).toBeDisabled()
    await expect(sheet.locator("[data-meeting-skip]")).toHaveCount(0)
    await sheet.getByLabel("안건 1", { exact: true }).fill("공동 실험 범위")
    await sheet.getByLabel("안건 1 메모").fill("- 샘플 두 종 먼저\n- 다음 주 재논의")
    await sheet.getByLabel("참고할 점").fill("장비 담당과 먼저 연락")
    await shot(page, "meeting-step-mid-pc.png")
    await expect(post).toHaveCount(0)
    await next(sheet, 4).click()

    // ④ 를 마치면 ⑤ 와 미리보기 · 올리기가 나온다
    await expect.poll(() => openSteps(sheet)).toEqual(["5", "preview"])
    await expect(post).toBeVisible()
    await sheet.locator("[data-meeting-photo-input]").setInputFiles(png("현장.png"))
    await expect(sheet.locator('[data-meeting-file="현장.png"]')).toBeVisible({ timeout: 30_000 })
    await next(sheet, 5).click()
    await expect(folded(sheet, 5)).toContainText("현장.png")
    await expect.poll(() => openSteps(sheet)).toEqual(["preview"])

    // 접힌 ② 를 다시 펼쳐 고친다
    await folded(sheet, 2).click()
    await expect.poll(() => openSteps(sheet)).toEqual(["2", "preview"])
    await sheet.getByLabel("장소").fill("본사 2층 회의실")
    await next(sheet, 2).click()
    await expect(folded(sheet, 2)).toContainText("본사 2층 회의실")

    const preview = sheet.locator("[data-meeting-preview]")
    await expect(preview).toContainText(`[회의록 · 외부 미팅] ${title}`)
    await expect(preview).toContainText("장소: 본사 2층 회의실")
    await expect(preview).toContainText("외부 참석: 손님(시험 기관)")
    await expect(preview).toContainText("- 샘플 두 종 먼저")
    await preview.scrollIntoViewIfNeeded()
    await shot(page, "meeting-preview-pc.png")

    await post.click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    const bubble = page.locator("[data-message-id]").filter({ hasText: title })
    await expect(bubble).toBeVisible({ timeout: 30_000 })
    // 말풍선은 맨 글자 — 마크다운 표시가 그대로 보이지 않는다
    await expect(bubble).toContainText(`[회의록 · 외부 미팅] ${title}`)
    await expect(bubble).not.toContainText("**")
    await shot(page, "meeting-posted-pc.png")

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title }, include: { message: { include: { files: true } } } })
    expect(note).toMatchObject({ kind: "external_meeting", roomId: "default-room", visibility: "internal", place: "본사 2층 회의실", orgText: "시험 기관", takeaways: "장비 담당과 먼저 연락" })
    expect(note.attendees).toEqual(expect.arrayContaining([{ name: "손님", affiliation: "시험 기관" }]))
    expect(note.message.files.map((f) => f.name)).toEqual(["현장.png"])
  })

  // 지키는 것: 단톡방에서 쓴 회의록은 그 방 참여자만 보고(공개 범위 room:<방>), 첨부도 그 방 참여자만 보는 파일이다. ② 는 건너뛰어도 제목 · 날짜가 남는다
  test("단톡방 — 내부 회의를 사람별 안건으로 올리고, 공개 범위는 그 방이다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")
    await page.goto(`/chat/${groupId}`)
    await page.locator("[data-message-id]").getByText("회의 정리 부탁해요", { exact: true }).waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    await sheet.locator('[data-meeting-kind="internal"]').click()
    await expect(step(sheet, 2)).toBeVisible()
    await sheet.locator("[data-meeting-skip]").click()
    await expect(folded(sheet, 2)).toContainText("내부 회의")
    await sheet.locator('[data-meeting-person="사원1"]').click()
    await next(sheet, 3).click()
    const agendaTitle = `ZQ 리플렛 ${Date.now()}`
    await sheet.getByLabel("안건 1", { exact: true }).fill(agendaTitle)
    await sheet.getByRole("group", { name: "안건 1 담당" }).getByRole("button", { name: "사원1" }).click()
    await next(sheet, 4).click()
    await expect(step(sheet, 5)).toBeVisible()
    await sheet.locator("[data-meeting-file-input]").setInputFiles({ name: "녹음.m4a", mimeType: "audio/mp4", buffer: Buffer.alloc(2048, 1) })
    await expect(sheet.locator('[data-meeting-file="녹음.m4a"]')).toBeVisible({ timeout: 30_000 })
    await next(sheet, 5).click()
    await expect(sheet.locator("[data-meeting-preview]")).toContainText("[사원1]")
    await sheet.locator("[data-meeting-post]").click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    await expect(page.locator("[data-message-id]").filter({ hasText: agendaTitle })).toBeVisible({ timeout: 30_000 })

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { roomId: groupId }, orderBy: { createdAt: "desc" }, include: { message: { include: { files: true } } } })
    const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
    expect(note).toMatchObject({ kind: "internal", title: "내부 회의", roomId: groupId, visibility: `room:${groupId}`, orgText: null, takeaways: null })
    expect(note.message.files).toHaveLength(1)
    expect(note.message.files[0]).toMatchObject({ name: "녹음.m4a", privateToUserId: me.id })
  })
})

test.describe("회의록 폰 @chat @mobile", () => {
  // 지키는 것: 폰에서는 ＋ 시트와 같은 아래 서랍으로 열리고, 화면 폭 안에서 한 단계씩 채워 나갈 수 있다
  test("＋ 시트에서 회의록 서랍을 열어 한 단계씩 채운다", async ({ page }) => {
    await login(page, "팀장")
    await page.goto("/chat/default-room")
    await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    // 서랍은 (올라오는 움직임이 끝나면) 화면 아래에 붙고 폭을 넘지 않는다
    await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height) }).toBe(844)
    expect((await sheet.boundingBox())!.width).toBeLessThanOrEqual(390)
    await expect.poll(() => openSteps(sheet)).toEqual(["1"])
    await shot(page, "meeting-step1-phone.png")

    await sheet.locator('[data-meeting-kind="event"]').tap()
    await expect(step(sheet, 2).getByLabel("제목")).toHaveValue("행사 · 교육 · 세미나")
    await sheet.locator("[data-meeting-skip]").tap()
    await expect(folded(sheet, 2)).toBeVisible()
    await sheet.locator("[data-meeting-skip]").tap()
    await expect(folded(sheet, 3)).toBeVisible()
    await expect.poll(() => openSteps(sheet)).toEqual(["4"])
    await sheet.getByLabel("안건 1", { exact: true }).fill("세미나 요약")
    await shot(page, "meeting-step-mid-phone.png")
    await next(sheet, 4).tap()
    await expect(step(sheet, 5)).toBeVisible()
    await sheet.locator("[data-meeting-skip]").tap()
    await expect.poll(() => openSteps(sheet)).toEqual(["preview"])
    await expect(sheet.locator("[data-meeting-post]")).toBeVisible()
    await sheet.locator("[data-meeting-preview]").scrollIntoViewIfNeeded()
    await shot(page, "meeting-preview-phone.png")
  })
})
