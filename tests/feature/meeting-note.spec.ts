/**
 * 회의록(M1, components/chat/meeting-note-sheet.tsx · app/api/meeting-notes) — 채팅 ＋ 메뉴 「회의록」 으로 한 단계씩 적고,
 * 올리면 그 방의 글 한 개가 된다. 사진 · 파일은 그 글의 첨부, 회의록 구조는 MeetingNote 한 행이고 공개 범위는 방을 따른다.
 * 데모 빌드에는 파일 저장이 없어 메뉴가 없다 — 가짜 NAS 를 띄운 시험 빌드(NEXT_PUBLIC_E2E_ATTACH)에서만 열린다.
 * 시트는 한 단계씩 열린다 — 처음엔 ①만, 마친 단계는 한 줄로 접히고 누르면 다시 펼친다. ① · ⑤ 는 꼭, ② · ③ · ④ · ⑥ 은 건너뛸 수 있다.
 * ② 언제 — 「시간」 스위치를 끄면(기본) 종일, 켜면 시작 · 끝. ③ 어디서. 제목은 ⑤ 안건 위에 있고 ① 종류로 미리 채우지 않는다.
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
const folded = (sheet: Locator, n: number) => sheet.locator(`[data-step-folded="${n}"]`)
const next = (sheet: Locator, n: number) => step(sheet, n).locator("[data-step-next]")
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
    await shot(page, "fix-pc-1-kind.png")

    // ① 을 고르면 접히고 ② 언제가 열린다 — 처음엔 종일
    await sheet.locator('[data-meeting-kind="external_meeting"]').click()
    await expect(folded(sheet, 1)).toContainText("외부 미팅")
    await expect.poll(() => openSteps(sheet)).toEqual(["2"])
    await expect(sheet.getByLabel("시작 시각")).toHaveCount(0)
    await shot(page, "fix-pc-2-when.png")
    await sheet.getByRole("switch", { name: "시간" }).click()
    await sheet.getByLabel("시작 시각").fill("10:00")
    await sheet.getByLabel("끝 시각").fill("11:30")
    await shot(page, "fix-pc-2-when-time.png")
    await next(sheet, 2).click()
    await expect(folded(sheet, 2)).toContainText("10:00~11:30")

    // ③ 어디서 — 칸 이름이 보인다
    await expect.poll(() => openSteps(sheet)).toEqual(["3"])
    await expect(step(sheet, 3).getByText("장소", { exact: true })).toBeVisible()
    await expect(step(sheet, 3).getByText("상대 기관", { exact: true })).toBeVisible()
    await sheet.getByLabel("장소").fill("본사 회의실")
    await sheet.getByLabel("상대 기관", { exact: true }).fill("시험 기관")
    await shot(page, "fix-pc-3-where.png")
    await next(sheet, 3).click()
    await expect(folded(sheet, 3)).toContainText("본사 회의실 · 시험 기관")

    await expect.poll(() => openSteps(sheet)).toEqual(["4"])
    // 나는 처음부터 참석자 — 사람 목록이 온 뒤에 요약에 이름이 남는다
    await expect(sheet.locator('[data-meeting-person="팀장"]')).toHaveAttribute("aria-pressed", "true")
    await sheet.getByLabel("외부 참석자 이름").fill("손님")
    await sheet.getByLabel("외부 참석자 소속").fill("시험 기관")
    await sheet.getByRole("button", { name: "외부 참석자 더하기" }).click()
    await shot(page, "fix-pc-4-who.png")
    await next(sheet, 4).click()
    await expect(folded(sheet, 4)).toContainText("팀장, 손님")

    // ⑤ 는 꼭 채운다 — 제목(종류로 미리 채우지 않는다)과 안건이 없으면 넘어가지 못하고 건너뛰기도 없다
    await expect.poll(() => openSteps(sheet)).toEqual(["5"])
    await expect(step(sheet, 5).getByLabel("제목")).toHaveValue("")
    await expect(next(sheet, 5)).toBeDisabled()
    await expect(sheet.locator("[data-step-skip]")).toHaveCount(0)
    await sheet.getByLabel("안건 1", { exact: true }).fill("공동 실험 범위")
    await expect(next(sheet, 5)).toBeDisabled()
    await step(sheet, 5).getByLabel("제목").fill(title)
    await sheet.getByLabel("안건 1 메모").fill("- 샘플 두 종 먼저\n- 다음 주 재논의")
    await sheet.getByLabel("참고할 점").fill("장비 담당과 먼저 연락")
    await shot(page, "fix-pc-5-what.png")
    await expect(post).toHaveCount(0)
    await next(sheet, 5).click()
    await expect(folded(sheet, 5)).toContainText(title)

    // ⑤ 를 마치면 ⑥ 과 미리보기 · 올리기가 나온다
    await expect.poll(() => openSteps(sheet)).toEqual(["6", "preview"])
    await expect(post).toBeVisible()
    await sheet.locator("[data-meeting-photo-input]").setInputFiles(png("현장.png"))
    await expect(sheet.locator('[data-meeting-file="현장.png"]')).toBeVisible({ timeout: 30_000 })
    await shot(page, "fix-pc-6-files.png")
    await next(sheet, 6).click()
    await expect(folded(sheet, 6)).toContainText("현장.png")
    await expect.poll(() => openSteps(sheet)).toEqual(["preview"])

    // 접힌 ③ 을 다시 펼쳐 고친다
    await folded(sheet, 3).click()
    await expect.poll(() => openSteps(sheet)).toEqual(["3", "preview"])
    await sheet.getByLabel("장소").fill("본사 2층 회의실")
    await next(sheet, 3).click()
    await expect(folded(sheet, 3)).toContainText("본사 2층 회의실")

    const preview = sheet.locator("[data-meeting-preview]")
    await expect(preview).toContainText(`[회의록 · 외부 미팅] ${title}`)
    await expect(preview).toContainText(" 10:00~11:30")
    await expect(preview).toContainText("장소: 본사 2층 회의실")
    await expect(preview).toContainText("외부 참석: 손님(시험 기관)")
    await expect(preview).toContainText("- 샘플 두 종 먼저")
    await preview.scrollIntoViewIfNeeded()
    await shot(page, "fix-pc-7-preview.png")

    await post.click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    // 채팅에는 글자 대신 회의록 카드 — 종류 배지 · 제목, 일시 · 장소 · 기관 · 참석 한 줄씩, 사진은 카드 안 썸네일
    const card = page.locator("[data-meeting-card]").filter({ hasText: title })
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card).toContainText("회의록 · 외부 미팅")
    await expect(card.locator("[data-meeting-card-title]")).toHaveText(title)
    for (const t of ["10:00~11:30", "본사 2층 회의실", "시험 기관", "손님(시험 기관)", "공동 실험 범위", "샘플 두 종 먼저", "장비 담당과 먼저 연락"]) await expect(card).toContainText(t)
    await expect(card.locator("[data-meeting-card-files] img")).toHaveCount(1)
    await expect(card).not.toContainText("- 일시:")
    await card.scrollIntoViewIfNeeded()
    await shot(page, "card-pc-1-external.png")

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title }, include: { message: { include: { files: true } } } })
    expect(note).toMatchObject({ kind: "external_meeting", roomId: "default-room", visibility: "internal", allDay: false, place: "본사 2층 회의실", orgText: "시험 기관", takeaways: "장비 담당과 먼저 연락" })
    expect(note.endsAt!.getTime() - note.startsAt.getTime()).toBe(90 * 60_000)
    expect(note.attendees).toEqual(expect.arrayContaining([{ name: "손님", affiliation: "시험 기관" }]))
    expect(note.message.files.map((f) => f.name)).toEqual(["현장.png"])
    // 글 본문은 그대로 — 검색 · 알림 · AI 가 읽는다
    expect(note.message.content.startsWith(`[회의록 · 외부 미팅] ${title}\n`)).toBe(true)
  })

  // 지키는 것: 단톡방에서 쓴 회의록은 그 방 참여자만 보고(공개 범위 room:<방>), 첨부도 그 방 참여자만 보는 파일이다. ② 를 건너뛰면 오늘 종일로 남는다
  test("단톡방 — 내부 회의를 사람별 안건으로 올리고, 공개 범위는 그 방이다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")
    await page.goto(`/chat/${groupId}`)
    await page.locator("[data-message-id]").getByText("회의 정리 부탁해요", { exact: true }).waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    await sheet.locator('[data-meeting-kind="internal"]').click()
    await expect(step(sheet, 2)).toBeVisible()
    await sheet.locator("[data-step-skip]").click()
    await expect(folded(sheet, 2)).toContainText("종일")
    await sheet.locator("[data-step-skip]").click()
    await expect(folded(sheet, 3)).toContainText("건너뜀")
    await sheet.locator('[data-meeting-person="사원1"]').click()
    await next(sheet, 4).click()
    const agendaTitle = `ZQ 리플렛 ${Date.now()}`
    await step(sheet, 5).getByLabel("제목").fill("주간 회의")
    await sheet.getByLabel("안건 1", { exact: true }).fill(agendaTitle)
    await sheet.getByRole("group", { name: "안건 1 담당" }).getByRole("button", { name: "사원1" }).click()
    // 기사화 여부 — 처음엔 미정, 고르면 접힌 요약 · 겉 글 · 카드에 남는다
    await expect(sheet.locator('[data-meeting-press="undecided"]')).toHaveAttribute("aria-pressed", "true")
    await sheet.locator('[data-meeting-press="planned"]').click()
    await next(sheet, 5).click()
    await expect(folded(sheet, 5)).toContainText(" · 기사화")
    await expect(step(sheet, 6)).toBeVisible()
    await sheet.locator("[data-meeting-file-input]").setInputFiles({ name: "녹음.m4a", mimeType: "audio/mp4", buffer: Buffer.alloc(2048, 1) })
    await expect(sheet.locator('[data-meeting-file="녹음.m4a"]')).toBeVisible({ timeout: 30_000 })
    await next(sheet, 6).click()
    await expect(sheet.locator("[data-meeting-preview]")).toContainText("[사원1]")
    await expect(sheet.locator("[data-meeting-preview]")).toContainText(" 종일")
    await sheet.locator("[data-meeting-post]").click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    const card = page.locator("[data-meeting-card]").filter({ hasText: agendaTitle })
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card).toContainText(" 종일")
    await expect(card).toContainText("[사원1]")
    await expect(card.locator('[data-meeting-card-press="planned"]')).toHaveText("기사화")

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { roomId: groupId }, orderBy: { createdAt: "desc" }, include: { message: { include: { files: true } } } })
    const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
    expect(note).toMatchObject({ pressPlan: "planned", kind: "internal", title: "주간 회의", roomId: groupId, visibility: `room:${groupId}`, allDay: true, endsAt: null, orgText: null, takeaways: null })
    // 종일은 그날 서울 자정
    expect(note.startsAt.toISOString()).toMatch(/T15:00:00\.000Z$/)
    expect(note.message.files).toHaveLength(1)
    expect(note.message.files[0]).toMatchObject({ name: "녹음.m4a", privateToUserId: me.id })
  })

  // 지키는 것: 첨부 녹화 이름(Zoom GMT = UTC)의 서울 날짜가 입력 날짜와 다르면 시트가 알리고, 누르면 그 시각으로 바뀐다. 막지는 않는다
  test("첨부 녹화 시각이 입력 날짜와 다르면 알리고 그 시각으로 바꾼다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "팀장")
    await page.goto(`/chat/${groupId}`)
    await page.locator("[data-message-id]").getByText("회의 정리 부탁해요", { exact: true }).waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    await sheet.locator('[data-meeting-kind="event"]').click()
    await sheet.getByLabel("날짜").fill("2026-12-09")
    await next(sheet, 2).click()
    await sheet.locator("[data-step-skip]").click()
    await next(sheet, 4).click()
    const title = `ZQ 웨비나 ${Date.now()}`
    await step(sheet, 5).getByLabel("제목").fill(title)
    await sheet.getByLabel("안건 1", { exact: true }).fill("발표 내용")
    await next(sheet, 5).click()
    const rec = "GMT20261208-020214_Recording_1920x1080.mp4"
    await sheet.locator("[data-meeting-file-input]").setInputFiles({ name: rec, mimeType: "video/mp4", buffer: Buffer.alloc(2048, 1) })
    await expect(sheet.locator(`[data-meeting-file="${rec}"]`)).toBeVisible({ timeout: 30_000 })

    const notice = sheet.locator("[data-meeting-time-mismatch]")
    await expect(notice).toContainText("첨부 녹화 2026.12.08 11:02")
    await expect(notice).toContainText("입력 2026.12.09(수) 종일")
    await expect(sheet.locator("[data-meeting-post]")).toBeEnabled()
    await notice.scrollIntoViewIfNeeded()
    await shot(page, "attach-time-pc-1-mismatch.png")

    await notice.locator("[data-meeting-time-use]").click()
    await expect(notice).toHaveCount(0)
    await expect(folded(sheet, 2)).toContainText("2026.12.08(화) 11:02~12:02")
    await next(sheet, 6).click()
    await expect(sheet.locator("[data-meeting-preview]")).toContainText("2026.12.08(화) 11:02~12:02")
    await shot(page, "attach-time-pc-2-applied.png")
    await sheet.locator("[data-meeting-post]").click()
    await expect(sheet).toBeHidden({ timeout: 30_000 })

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title } })
    expect(note).toMatchObject({ kind: "event", allDay: false })
    expect(note.startsAt.toISOString()).toBe("2026-12-08T02:02:00.000Z")
  })
})

test.describe("회의록 폰 @chat @mobile", () => {
  // 지키는 것: 폰에서는 ＋ 시트와 같은 아래 서랍으로 열리고, 화면 폭 안에서 한 단계씩 채워 나갈 수 있다
  // 지키는 것(폰 피드백 2026-12-09): 시작 · 끝 시각이 같아도(폰 시각 칸은 누르기만 해도 지금 시각이 들어간다) 다음으로 넘어간다,
  // 날짜 · 시각 칸이 서랍 밖으로 넘치지 않는다, 다음 단추는 44px 이상 높이에 가로로 꽉 찬다, 제목은 종류로 미리 채우지 않는다
  test("＋ 시트에서 회의록 서랍을 열어 한 단계씩 채운다", async ({ page }) => {
    await login(page, "팀장")
    await page.goto("/chat/default-room")
    await page.locator("[data-composer-pill] textarea").first().waitFor({ timeout: 30_000 })
    const sheet = await openMeetingNote(page)
    // 서랍은 (올라오는 움직임이 끝나면) 화면 아래에 붙고 폭을 넘지 않는다
    await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height) }).toBe(844)
    expect((await sheet.boundingBox())!.width).toBeLessThanOrEqual(390)
    await expect.poll(() => openSteps(sheet)).toEqual(["1"])
    await shot(page, "fix-phone-1-kind.png")

    // 캡처(feedback-phone-step2-261209.png)의 상태 — 행사 · 교육 · 세미나, 시작 · 끝 11:43, 장소 · 기관 「테스트」
    await sheet.locator('[data-meeting-kind="event"]').tap()
    await expect.poll(() => openSteps(sheet)).toEqual(["2"])
    await expect(step(sheet, 2).getByLabel("제목")).toHaveCount(0)
    await shot(page, "fix-phone-2-when.png")
    await sheet.getByRole("switch", { name: "시간" }).tap()
    await sheet.getByLabel("시작 시각").fill("11:43")
    await sheet.getByLabel("끝 시각").fill("11:43")
    const body = (await sheet.locator("[data-meeting-body]").boundingBox())!
    for (const label of ["날짜", "시작 시각", "끝 시각"]) {
      const b = (await sheet.getByLabel(label).boundingBox())!
      expect(b.x + b.width, `${label} 칸이 서랍 밖으로 넘친다`).toBeLessThanOrEqual(body.x + body.width)
    }
    const nb = (await next(sheet, 2).boundingBox())!
    const sb = (await step(sheet, 2).boundingBox())!
    expect(nb.height).toBeGreaterThanOrEqual(44)
    expect(Math.round(nb.width)).toBe(Math.round(sb.width))
    await shot(page, "fix-phone-2-when-time.png")
    await expect(next(sheet, 2)).toBeEnabled()
    await next(sheet, 2).tap()
    // 같은 시각은 시작만 남는다
    await expect(folded(sheet, 2)).toContainText("11:43")
    await expect(folded(sheet, 2)).not.toContainText("~")

    await expect.poll(() => openSteps(sheet)).toEqual(["3"])
    await sheet.getByLabel("장소").fill("테스트")
    await sheet.getByLabel("상대 기관", { exact: true }).fill("테스트")
    await shot(page, "fix-phone-3-where.png")
    await next(sheet, 3).tap()
    await expect(folded(sheet, 3)).toContainText("테스트 · 테스트")

    await expect.poll(() => openSteps(sheet)).toEqual(["4"])
    await expect(sheet.locator('[data-meeting-person="팀장"]')).toHaveAttribute("aria-pressed", "true")
    await shot(page, "fix-phone-4-who.png")
    await sheet.locator("[data-step-skip]").tap()
    await expect(folded(sheet, 4)).toBeVisible()

    await expect.poll(() => openSteps(sheet)).toEqual(["5"])
    await expect(step(sheet, 5).getByLabel("제목")).toHaveValue("")
    await step(sheet, 5).getByLabel("제목").fill("세미나 다녀옴")
    await sheet.getByLabel("안건 1", { exact: true }).fill("세미나 요약")
    // 안건이 많으면 카드는 처음 세 개만 보인다 — 네 개를 적는다
    for (const [i, t] of [[2, "질의응답"], [3, "후속 연락처"], [4, "다음 행사 일정"]] as const) {
      await sheet.getByRole("button", { name: "안건 더하기" }).tap()
      await sheet.getByLabel(`안건 ${i}`, { exact: true }).fill(t)
    }
    await shot(page, "fix-phone-5-what.png")
    await next(sheet, 5).tap()
    await expect(step(sheet, 6)).toBeVisible()
    await shot(page, "fix-phone-6-files.png")
    await sheet.locator("[data-step-skip]").tap()
    await expect.poll(() => openSteps(sheet)).toEqual(["preview"])
    await expect(sheet.locator("[data-meeting-post]")).toBeVisible()
    const preview = sheet.locator("[data-meeting-preview]")
    await expect(preview).toContainText("[회의록 · 행사 · 교육 · 세미나] 세미나 다녀옴")
    await expect(preview).toContainText(/일시: \d{4}\.\d{2}\.\d{2}\(.\) 11:43\n/)
    await preview.scrollIntoViewIfNeeded()
    await shot(page, "fix-phone-7-preview.png")

    // 올리면 채팅에 회의록 카드 — 안건은 세 개만, 나머지는 펼친다
    await sheet.locator("[data-meeting-post]").tap()
    await expect(sheet).toBeHidden({ timeout: 30_000 })
    const card = page.locator("[data-meeting-card]").filter({ hasText: "세미나 다녀옴" }).last()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card).toContainText("회의록 · 행사 · 교육 · 세미나")
    await expect(card.locator("[data-meeting-card-agenda]")).toHaveCount(3)
    await expect(card).not.toContainText("다음 행사 일정")
    const box = (await card.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    await card.scrollIntoViewIfNeeded()
    await shot(page, "card-phone-1-folded.png")
    await card.locator("[data-meeting-card-more]").tap()
    await expect(card.locator("[data-meeting-card-agenda]")).toHaveCount(4)
    await expect(card).toContainText("다음 행사 일정")
    await card.scrollIntoViewIfNeeded()
    await shot(page, "card-phone-2-open.png")
  })
})
