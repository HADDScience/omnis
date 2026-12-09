/**
 * 같은 일을 두 길로 — 갖춘 폼(＋ 메뉴)과 자유롭게 쓰는 명령(/). 두 길은 같은 처리 경로로 들어간다.
 * - ＋ 「업무 지시」 폼(components/chat/task-form-sheet.tsx)은 답을 `/업무 …` 한 줄로 만들어 입력창의 보내기와 같은 길로 보낸다 →
 *   업무 등록 창 → POST /api/tasks. 그래서 `/업무 …` 를 직접 쓴 것과 창의 처음 값 · 만들어지는 업무가 같다.
 * - `/회의록 …` 은 AI 가 나눈 초안(POST /api/ai/structure-meeting)으로 회의록 시트를 미리보기까지 채워 연다 → 올리기는 ＋ 「회의록」 과 같은 POST /api/meeting-notes.
 *   CI 에는 AI 키가 없어 규칙 나누기(lib/meeting-draft.ts fallbackMeetingDraft)로 돈다 — 원문에 없는 칸은 비운다.
 * E2E_SHOTS_DIR 를 주면 단계별 화면을 거기에도 남긴다(보고용).
 */
import path from "node:path"
import { expect, test, type Locator, type Page, type Request } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const SHOTS = process.env.E2E_SHOTS_DIR

const COMPANY = "/chat/default-room"
const box = (page: Page) => page.locator("[data-composer-pill] textarea").first()
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

const shot = async (page: Page, name: string) => {
  const body = await page.screenshot({ animations: "disabled", ...(SHOTS ? { path: path.join(SHOTS, name) } : {}) })
  await test.info().attach(name, { body, contentType: "image/png" })
}

test.afterAll(async () => {
  await prisma?.$disconnect()
})

async function enter(page: Page) {
  await login(page, "팀장")
  await page.goto(COMPANY)
  await box(page).waitFor({ timeout: 30_000 })
  await expect.poll(() => box(page).evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
}

async function openPlusItem(page: Page, name: string) {
  const plus = page.locator('[data-composer-pill] button[aria-label="추가"]').first()
  if (isPhone(page)) {
    await plus.tap()
    await page.locator("[data-composer-plus-sheet]").getByRole("button", { name }).tap()
  } else {
    await plus.click()
    await page.getByRole("menuitem", { name }).click()
  }
}

const press = (page: Page, l: Locator) => (isPhone(page) ? l.tap() : l.click())
const nextOf = (sheet: Locator, n: number) => sheet.locator(`[data-task-step="${n}"] [data-step-next]`)

/** 업무 지시 폼을 끝까지 채워 미리보기에 이른다 — ① 무엇을(입력창 글) ② 사원1 ③ 내일 ④ 결과물 */
async function fillTaskForm(page: Page, what: string, shots?: string) {
  await box(page).fill(what)
  await openPlusItem(page, "업무 지시")
  const sheet = page.locator("[data-task-sheet]")
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole("textbox", { name: "할 일" })).toHaveValue(what)
  // 처음엔 ①만 — 미리보기 · 보내기는 아직 없다
  await expect(sheet.locator("[data-task-step]")).toHaveCount(1)
  await expect(sheet.locator("[data-task-send]")).toHaveCount(0)
  if (shots) await shot(page, `${shots}-step1.png`)
  await press(page, nextOf(sheet, 1))
  // ② 담당은 꼭 — 고르기 전엔 다음으로 못 간다
  await expect(nextOf(sheet, 2)).toBeDisabled()
  await press(page, sheet.locator('[data-task-person="사원1"]'))
  await press(page, nextOf(sheet, 2))
  await press(page, sheet.locator('[data-task-deadline="내일"]'))
  await press(page, nextOf(sheet, 3))
  await sheet.getByRole("textbox", { name: "결과물" }).fill("견적서 PDF")
  if (shots) await shot(page, `${shots}-step-mid.png`)
  await press(page, nextOf(sheet, 4))
  await expect(sheet.locator("[data-task-preview]")).toBeVisible()
  if (shots) await shot(page, `${shots}-preview.png`)
  return sheet
}

/** 업무 등록 창의 처음 값 — 초기값이 다 들어온 뒤(담당 칩이 눌린 뒤)에 읽는다 */
async function modalValues(page: Page) {
  const dialog = page.getByRole("dialog", { name: "업무 등록" })
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  const owners = dialog.getByRole("group", { name: "담당자 선택" }).locator('button[aria-pressed="true"]')
  await expect(owners.first()).toBeVisible({ timeout: 15_000 })
  return {
    dialog,
    values: {
      name: await dialog.getByRole("textbox", { name: "제목" }).inputValue(),
      deadline: await dialog.locator("#task-deadline").inputValue(),
      // 칩은 아바타 글자 + 이름 — 이름(마지막 글 마디)만 읽는다
      owners: await owners.evaluateAll((els) => els.map((e) => e.lastChild?.textContent?.trim() ?? "")),
    },
  }
}

/** 등록 — 보낸 요청 본문을 돌려준다 */
async function submitTask(page: Page, dialog: Locator) {
  const req = page.waitForRequest((r: Request) => r.method() === "POST" && new URL(r.url()).pathname.endsWith("/api/tasks"))
  const res = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/api/tasks"))
  await dialog.locator('button[type="submit"]').click()
  const body = (await req).postDataJSON() as Record<string, unknown>
  expect((await res).ok()).toBe(true)
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  return body
}

test.describe("업무 지시 폼 = /업무 명령 @chat", () => {
  test.describe.configure({ mode: "serial" })

  // 지키는 것: ＋ 「업무 지시」 폼은 한 단계씩 묻고(① · ② 는 꼭, ③ · ④ 는 건너뛸 수 있다), 미리보기의 `/업무 …` 한 줄을 그대로 보낸다
  // 지키는 것: 폼으로 보낸 것과 같은 글을 `/업무 …` 로 직접 쓴 것은 업무 등록 창의 처음 값 · POST /api/tasks 본문 · 만들어진 업무가 같다
  test("폼으로 보낸 것과 /업무 를 직접 쓴 것의 결과가 같다", async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await enter(page)
    const stamp = Date.now()
    const formWhat = `ZQ 폼 ${stamp}`
    const typedWhat = `ZQ 직접 ${stamp}`

    // 1) 폼
    const sheet = await fillTaskForm(page, formWhat, "task-form-pc")
    const expectedRaw = `/업무 @사원1 내일까지 ${formWhat} 결과물: 견적서 PDF`
    await expect(sheet.locator("[data-task-preview]")).toHaveText(expectedRaw)
    await sheet.locator("[data-task-send]").click()
    await expect(sheet).toBeHidden()
    const a = await modalValues(page)
    await shot(page, "task-form-pc-modal.png")
    const bodyA = await submitTask(page, a.dialog)
    // 입력창에 쓰던 글은 보낸 뒤 비운다
    await expect(box(page)).toHaveValue("")

    // 2) 직접 쓰기 — 같은 글(무엇을 만 다르다)
    await box(page).fill(expectedRaw.replace(formWhat, typedWhat))
    await box(page).press("Enter")
    const b = await modalValues(page)
    const bodyB = await submitTask(page, b.dialog)

    const same = (v: unknown) => JSON.parse(JSON.stringify(v).replaceAll(formWhat, "<무엇>").replaceAll(typedWhat, "<무엇>"))
    expect(same(a.values)).toEqual(same(b.values))
    expect(a.values.owners).toEqual(["사원1"])
    expect(a.values.deadline).not.toBe("")
    expect(same(bodyA)).toEqual(same(bodyB))
    expect(bodyA.rawCommand).toBe(expectedRaw)

    if (LOCAL_DB) {
      const rows = await prisma.task.findMany({
        where: { OR: [{ name: { contains: formWhat } }, { name: { contains: typedWhat } }] },
        select: { name: true, deadline: true, assignees: { select: { user: { select: { name: true } } } } },
        orderBy: { createdAt: "asc" },
      })
      expect(rows).toHaveLength(2)
      expect(rows[0].deadline?.toISOString()).toBe(rows[1].deadline?.toISOString())
      expect(rows.map((r) => r.assignees.map((x) => x.user.name))).toEqual([["사원1"], ["사원1"]])
      // 채팅에는 두 길 모두 `/업무 …` 원문과 업무 카드가 남는다
      for (const what of [formWhat, typedWhat]) {
        expect(await prisma.chatMessage.count({ where: { content: { startsWith: "/업무 @사원1", contains: what } } })).toBe(1)
      }
    }
  })

  // 지키는 것: 건너뛸 수 있는 ③ · ④ 를 건너뛰면 그 칸 없이 `/업무 @담당 할 일` 만 보낸다
  test("③ · ④ 를 건너뛰면 마감 · 결과물 없이 보낸다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await enter(page)
    await box(page).fill(`ZQ 건너뛰기 ${Date.now()}`)
    await openPlusItem(page, "업무 지시")
    const sheet = page.locator("[data-task-sheet]")
    await nextOf(sheet, 1).click()
    await sheet.locator('[data-task-person="사원1"]').click()
    await nextOf(sheet, 2).click()
    await sheet.locator("[data-step-skip]").click()
    await sheet.locator("[data-step-skip]").click()
    await expect(sheet.locator("[data-task-preview]")).toHaveText(/^\/업무 @사원1 ZQ 건너뛰기 \d+$/)
    await sheet.locator("[data-task-send]").click()
    const { values } = await modalValues(page)
    expect(values.deadline).toBe("")
  })
})

test.describe("슬래시 명령 자리표시 @chat", () => {
  // 지키는 것: 자동완성으로 「/업무」 를 고르면 입력칸에 「/업무 」 가 들어가고 뒤에 회색 「<업무 내용>」 이 보인다.
  // 자리표시는 글자가 아니다(입력칸 값에 없다) — 한 글자라도 치면 사라진다
  test("/업무 를 고르면 <업무 내용> 이 회색으로, 치기 시작하면 사라진다", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await enter(page)
    await box(page).click()
    await box(page).pressSequentially("/업")
    await page.locator("[data-composer-autocomplete]").getByText("/업무", { exact: true }).click()
    await expect(box(page)).toHaveValue("/업무 ")
    const ghost = page.locator("[data-composer-pill] [data-composer-ghost]")
    await expect(ghost).toHaveText("/업무 <업무 내용>")
    await expect(ghost).toHaveAttribute("aria-hidden", "true")
    await shot(page, "slash-hint-pc.png")
    await box(page).pressSequentially("보")
    await expect(box(page)).toHaveValue("/업무 보")
    await expect(ghost).toHaveCount(0)
    await box(page).fill("")
  })
})

test.describe("/회의록 명령 @chat", () => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 본다")
  test.skip(!process.env.E2E_FAKE_NAS_URL, "가짜 NAS 가 없다(E2E_FAKE_NAS_URL) — 시험 빌드가 아니면 회의록이 없다")
  test.describe.configure({ mode: "serial" })

  // 지키는 것: 원문에 없는 칸은 비운다 — 지어내지 않는다
  test("나누지 못한 칸은 비운다", async ({ page }) => {
    await enter(page)
    const res = await page.request.post("/api/ai/structure-meeting", { data: { roomId: "default-room", text: "/회의록 리플렛 시안 이야기함" } })
    expect(res.ok()).toBe(true)
    const { draft } = await res.json()
    expect(draft.title).toBe("리플렛 시안 이야기함")
    expect(draft).toMatchObject({ kind: null, date: null, startTime: null, place: null, orgText: null, outside: [], agenda: [], takeaways: null })
  })

  // 지키는 것: `/회의록 …` 은 보내지지 않고, 나눈 초안으로 회의록 시트가 미리보기까지 채워져 열린다
  // 지키는 것: 올리기는 ＋ 「회의록」 과 같은 POST /api/meeting-notes — 그 방에 회의록 글 한 개와 MeetingNote 한 행
  test("/회의록 → 채워진 미리보기 → 올리면 회의록 한 개", async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await enter(page)
    const title = `ZQ 주간회의 ${Date.now()}`
    const text = [`/회의록 ${title}`, "일시: 12/8 10:00~11:00", "장소: 본사 회의실", "참석: 사원1", "1. 리플렛 최종본", "  - 인쇄 업체 두 곳 비교", "2. 과제 결과 통보"].join("\n")
    await box(page).fill(text)
    const structured = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/api/ai/structure-meeting"))
    await box(page).press("Enter")
    expect((await structured).ok()).toBe(true)

    const sheet = page.locator("[data-meeting-sheet]")
    await expect(sheet).toBeVisible()
    const preview = sheet.locator("[data-meeting-preview]")
    await expect(preview).toBeVisible()
    await expect(preview).toContainText(title)
    await expect(preview).toContainText("본사 회의실")
    await expect(preview).toContainText("리플렛 최종본")
    await expect(preview).toContainText("인쇄 업체 두 곳 비교")
    await expect(preview).toContainText("과제 결과 통보")
    // 쓴 글은 채팅에 보내지지 않았다 — 입력칸에 그대로 있다
    await expect(box(page)).toHaveValue(text)
    expect(await prisma.chatMessage.count({ where: { content: { startsWith: "/회의록" , contains: title } } })).toBe(0)
    await preview.scrollIntoViewIfNeeded()
    await shot(page, "meeting-command-pc-preview.png")

    const posted = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/api/meeting-notes"))
    await sheet.locator("[data-meeting-post]").click()
    expect((await posted).ok()).toBe(true)
    await expect(sheet).toBeHidden()
    await expect(box(page)).toHaveValue("")

    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title }, select: { kind: true, allDay: true, place: true, agenda: true, attendees: true, startsAt: true, endsAt: true, messageId: true } })
    const [me, a] = await Promise.all(["팀장", "사원1"].map((name) => prisma.user.findFirstOrThrow({ where: { name }, select: { id: true } })))
    expect(note.kind).toBe("internal")
    expect(note.place).toBe("본사 회의실")
    expect(note.attendees).toEqual([{ userId: me.id }, { userId: a.id }])
    expect((note.agenda as { title: string }[]).map((x) => x.title)).toEqual(["리플렛 최종본", "과제 결과 통보"])
    // 시각을 읽었으니 종일이 아니다
    expect(note.allDay).toBe(false)
    expect(note.endsAt!.getTime() - note.startsAt.getTime()).toBe(60 * 60_000)
    const msg = await prisma.chatMessage.findUniqueOrThrow({ where: { id: note.messageId }, select: { content: true, roomId: true } })
    expect(msg.content).toContain(title)
    await expect(page.getByText(title).first()).toBeVisible()
  })
})

test.describe("폰 — 업무 지시 폼 · /회의록 @mobile", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  // 지키는 것: 폰에서도 업무 지시 폼은 아래 시트로 한 단계씩 열리고, 보내면 업무 등록 창이 뜬다
  test("업무 지시 폼 — 한 단계씩 채워 보낸다", async ({ page }) => {
    test.setTimeout(90_000)
    await enter(page)
    const what = `ZQ 폰 폼 ${Date.now()}`
    const sheet = await fillTaskForm(page, what, "task-form-phone")
    await sheet.locator("[data-task-send]").tap()
    const { values } = await modalValues(page)
    expect(values.owners).toEqual(["사원1"])
    expect(values.name).toBe(`${what} 결과물: 견적서 PDF`)
  })

  // 지키는 것: 폰에서도 `/회의록 …` 은 채워진 회의록 시트를 연다. 시각을 못 읽으면 종일로 연다(② 「시간」 스위치 꺼짐) — 올리면 allDay
  test("/회의록 — 채워진 미리보기, 시각이 없으면 종일", async ({ page }) => {
    test.skip(!process.env.E2E_FAKE_NAS_URL || !LOCAL_DB, "가짜 NAS · 시험 DB 가 있어야 한다")
    test.setTimeout(90_000)
    await enter(page)
    const title = `ZQ 폰 회의 ${Date.now()}`
    await box(page).fill([`/회의록 ${title}`, "장소: 본사 회의실", "1. 리플렛 최종본"].join("\n"))
    await page.locator('[data-composer-pill] button[aria-label="보내기"]').first().tap()
    const sheet = page.locator("[data-meeting-sheet]")
    await expect(sheet.locator("[data-meeting-preview]")).toBeVisible({ timeout: 15_000 })
    // 「회의」 로 종류(내부 회의)까지 나뉘어 ① ~ ④ 가 접히고 미리보기가 열린다. 폰은 아래에 붙은 시트다
    await expect.poll(() => sheet.evaluate((el) => Math.round(el.getBoundingClientRect().bottom))).toBe(844)
    await expect(sheet.locator("[data-meeting-preview]")).toContainText("종일")
    await shot(page, "meeting-command-phone-preview.png")
    // ② 를 펼치면 「시간」 스위치가 꺼져 있다
    await sheet.locator('[data-step-folded="2"]').tap()
    await expect(sheet.locator('[data-meeting-step="2"]')).toBeVisible()
    await expect(sheet.getByRole("textbox", { name: "시작 시각" }).or(sheet.locator('input[aria-label="시작 시각"]'))).toHaveCount(0)
    await sheet.locator('[data-meeting-step="2"] [data-step-next]').tap()
    await sheet.locator("[data-meeting-post]").tap()
    await expect(sheet).toBeHidden({ timeout: 15_000 })
    const note = await prisma.meetingNote.findFirstOrThrow({ where: { title }, select: { allDay: true, endsAt: true, place: true } })
    expect(note).toEqual({ allDay: true, endsAt: null, place: "본사 회의실" })
  })
})
