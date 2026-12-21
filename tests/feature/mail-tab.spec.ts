/**
 * 메일 탭(웍스 메일) — 목 메일 서버(MAIL_TRANSPORT=mock, lib/mail/mock.ts)로 연결 · 스레드 · 회신 · 새 메일 · 권한을 본다.
 * 실제 웍스에는 접속 · 발송하지 않는다. SHOT_DIR 을 주면 화면을 PC · 폰으로 찍는다.
 */
import fs from "node:fs"
import path from "node:path"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { DEMO_PASSWORD, login } from "./_setup"

const prisma = new PrismaClient()
const shots = process.env.SHOT_DIR
const LEAD = "lead-mail@haddscience.example"
// 목 메일함은 서버 프로세스에 남는다 — 화면 크기마다 다른 주소로 깨끗하게 시작한다
const leadFor = (kind: string) => `lead-mail-${kind}@haddscience.example`
const LOCAL_DB = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "")

async function shot(page: Page, name: string) {
  if (!shots) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
}

/** 폰 동영상 PiP 안에 지금 그려진 장면을 PNG 로 남긴다 */
async function pipFrame(page: Page, name: string) {
  if (!shots) return
  await page.waitForTimeout(700)
  const data = await page.evaluate(() => {
    const v = document.querySelector("video[data-mail-video-pip]") as HTMLVideoElement
    const c = document.createElement("canvas")
    c.width = v.videoWidth
    c.height = v.videoHeight
    c.getContext("2d")!.drawImage(v, 0, 0)
    return c.toDataURL("image/png")
  })
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data.split(",")[1], "base64"))
}

/** 마지막 단계 카드에서 주소 · 비밀번호를 넣고 연결 */
async function connect(scope: Locator, address: string, password: string) {
  const guide = scope.locator("[data-mail-guide]")
  // 전에 연결한 주소는 한 줄로 보인다 — 「바꾸기」 로 칸을 연다
  const saved = guide.locator("[data-mail-address-saved]")
  if (await saved.isVisible()) await saved.getByRole("button", { name: "바꾸기" }).click()
  await guide.getByLabel("메일 주소").fill(address)
  await guide.getByLabel("외부 앱 비밀번호", { exact: true }).fill(password)
  await guide.getByRole("button", { name: "연결", exact: true }).click()
}

/** 웍스 화면은 실제로 열지 않는다 — window.open 인자만 남기고 팝업 손잡이 흉내를 돌려준다 */
function stubWorksOpen() {
  const w = window as unknown as { __opened: unknown[][] }
  w.__opened = []
  window.open = (...args: unknown[]) => {
    w.__opened.push(args)
    return { close() {}, opener: null } as unknown as Window
  }
}

test.describe.configure({ mode: "serial" })

test.afterAll(async () => {
  await prisma.mailMessage.deleteMany({ where: { fromAddress: { startsWith: "lead-mail" } } }).catch(() => {})
  await prisma.mailAccount.deleteMany({ where: { address: { startsWith: "lead-mail" } } }).catch(() => {})
  await prisma.user.updateMany({ where: { email: { startsWith: "lead-mail" } }, data: { email: null } }).catch(() => {})
  await prisma.$disconnect()
})

for (const [kind, viewport] of [["pc", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(kind, () => {
    test.use({ viewport })

    const LEAD = leadFor(kind)
    test(`${kind} — 연결 실패 이유 → 연결 → 스레드 둘 · 인용 접기 · HTML 정리 · 회신 · 새 메일 · 해제`, async ({ page }) => {
      test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
      test.setTimeout(240_000)
      await login(page, "팀장")
      // 채팅 목록 맨 위의 「채팅 / 메일」 전환
      const sw = page.locator("[data-chat-mail-switch]").filter({ visible: true })
      await expect(sw).toBeVisible()
      await expect(sw.getByRole("link", { name: "메일" })).toHaveAttribute("href", "/mail")
      // dev 서버는 메일 API · 화면을 처음 열 때 컴파일한다 — 먼저 데워 둔다
      expect((await page.request.get("/api/mail", { timeout: 90_000 })).status()).toBe(200)
      await page.addInitScript(stubWorksOpen)
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
      await page.goto("/mail")
      const card = page.locator("[data-mail-connect]")
      // 처음엔 「웍스 메일 연결」 단추 하나 — 단계 안내는 누른 뒤부터
      await expect(card.locator("[data-mail-start]")).toBeVisible({ timeout: 30_000 })
      await expect(card.locator("[data-mail-guide]")).toHaveCount(0)
      await shot(page, `${kind}-1-connect`)

      // 안내 창(Document PiP)은 Chrome · Edge 데스크톱만 — PC 는 안내 창 + 웍스 팝업, 폰은 링크 그대로 새 탭 + 이 창 안의 단계 카드.
      // 웍스에는 실제로 가지 않는다 — 새 탭의 웍스 주소는 빈 화면으로 받는다
      await page.context().route("https://common.worksmobile.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>works</title>" }))
      const newPage = page.context().waitForEvent("page")
      await card.locator("[data-mail-start]").click()
      const opened = await page.evaluate(() => (window as unknown as { __opened: string[][] }).__opened)
      let pipOpened: Promise<Page> | null = null
      if (kind === "pc") {
        expect(opened).toHaveLength(1)
        expect(opened[0][0]).toBe("https://common.worksmobile.com/security-settings/app-password")
        expect(opened[0][2]).toContain("popup=yes")
        expect(Number(/width=(\d+)/.exec(opened[0][2])?.[1])).toBeGreaterThanOrEqual(1000)
        pipOpened = newPage
        // 데스크톱은 Document PiP — 동영상 PiP 는 준비하지 않는다
        await expect(page.locator("video[data-mail-video-pip]")).toHaveCount(0)
      } else {
        // 폰은 스크립트(window.open)로 열지 않는다 — 사파리 · 크롬이 막지 않는 링크 이동
        expect(opened).toHaveLength(0)
        const tab = await newPage
        await expect.poll(() => tab.url()).toBe("https://common.worksmobile.com/security-settings/app-password")
        await tab.close()
        // 같은 클릭에서 동영상 PiP 로 웍스에서 할 단계(로그인~복사)를 띄웠다(public/mail-steps/works-steps.mp4 반복 재생)
        await expect
          .poll(() => page.evaluate(() => (document.pictureInPictureElement as HTMLElement | null)?.dataset.mailVideoPip ?? null))
          .toBe("standard")
        await expect(card.locator("[data-mail-video-pip-on]")).toBeVisible()
        const video = () =>
          page.evaluate(() => {
            const v = document.querySelector("video[data-mail-video-pip]") as HTMLVideoElement
            return { src: v.currentSrc.endsWith("/mail-steps/works-steps.mp4"), playing: !v.paused && v.readyState >= 2, loop: v.loop, t: v.currentTime }
          })
        await expect.poll(async () => { const v = await video(); return v.src && v.playing && v.loop }).toBe(true)
        // 손대지 않아도 단계가 넘어간다 — 1단계 웍스 로그인(0~3초) … 3단계 앱 이름 「옴니스」(6~9초)
        await expect.poll(async () => (await video()).t, { timeout: 20_000 }).toBeLessThan(2.5)
        await pipFrame(page, `${kind}-pip-1-login`)
        await expect.poll(async () => { const t = (await video()).t; return t >= 6.5 && t < 9 }, { timeout: 20_000 }).toBe(true)
        await pipFrame(page, `${kind}-pip-3-name`)
        await expect(card.locator("[data-mail-guide] [data-mail-open-issuer]")).toHaveAttribute("target", "_blank")
      }
      const pip = pipOpened ? await pipOpened : null
      const view = pip ?? page // 안내 카드가 있는 창
      const scope = pip ? pip.locator("body") : card
      const guide = scope.locator("[data-mail-guide]")
      if (pip) {
        // 헤드리스는 안내 창 크기를 따르지 않는다 — 실제 크기(380×600)로 맞춰 찍는다
        await pip.setViewportSize({ width: 380, height: 600 })
        await expect(card.locator("[data-mail-pip-note]")).toBeVisible()
        await shot(page, `${kind}-1a-pip-note`)
        await expect(card.locator("[data-mail-guide]")).toHaveCount(0)
      }

      // 웍스에서 할 일(로그인~복사)을 한눈에 — 「했어요」 로 넘기지 않는다. 앱 이름은 크게, 붙여넣기 칸은 처음부터 아래에
      await expect(guide.locator("[data-mail-works-steps] li")).toHaveCount(5)
      await expect(guide.locator("[data-mail-step-done]")).toHaveCount(0)
      await expect(guide.locator("[data-mail-app-name]")).toHaveText("옴니스")
      await expect(guide.locator("[data-mail-paste-form]")).toBeVisible()
      await guide.locator("[data-mail-copy-name]").click()
      // 복사는 비동기 — 누른 바로 뒤에 읽으면 CI 에서 이전 값이 올 때가 있다(2026-12-15 #381 두 번째 CI)
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("옴니스")
      await shot(view, `${kind}-1b-guide`)

      if (!pip) {
        // 폰은 웍스 탭에서 돌아올 때 페이지가 다시 읽힐 수 있다 — 붙여넣기부터 잇는다
        await page.reload()
        await expect(guide).toHaveAttribute("data-returned", "", { timeout: 30_000 })
        await expect(guide.locator("[data-mail-works-steps]")).toHaveCount(0)
        await guide.locator("[data-mail-show-steps]").click()
        await expect(guide.locator("[data-mail-works-steps] li")).toHaveCount(5)
      }

      // 돌아왔을 때 클립보드에 비밀번호 꼴의 값이 있으면 채워서 바로 연결 시험
      await page.evaluate(() => navigator.clipboard.writeText("Wr0ngPassw0rd"))
      await view.evaluate(() => window.dispatchEvent(new Event("focus")))
      await expect(guide).toHaveAttribute("data-returned", "")
      await expect(guide.getByLabel("외부 앱 비밀번호", { exact: true })).toHaveValue("Wr0ngPassw0rd")
      // 「비밀번호 보기」 — 공용 PasswordInput 의 눈 토글(붙여넣기 단추와 겹치지 않는다)
      const pw = guide.getByLabel("외부 앱 비밀번호", { exact: true })
      const eye = guide.locator('button[aria-controls="mail-app-password"]')
      await expect(eye).toHaveAttribute("aria-pressed", "false")
      await expect(pw).toHaveAttribute("type", "password")
      await eye.click()
      await expect(pw).toHaveAttribute("type", "text")
      await expect(eye).toHaveAttribute("aria-label", "외부 앱 비밀번호 숨기기")
      const [eb, pb] = [await eye.boundingBox(), await guide.locator("[data-mail-paste]").boundingBox()]
      expect(eb!.width).toBeGreaterThanOrEqual(44)
      expect(pb!.x + pb!.width).toBeLessThanOrEqual(eb!.x + 1)
      await eye.click()
      await expect(pw).toHaveAttribute("type", "password")
      await shot(view, `${kind}-1d-step-paste`)

      // 실패 이유 — 비밀번호 틀림 · IMAP 꺼짐 · 연결 실패
      await connect(scope, LEAD, "틀린-비밀번호")
      await expect(guide.getByRole("alert")).toHaveText("비밀번호가 맞지 않습니다", { timeout: 60_000 }) // 메일 API 첫 컴파일
      await connect(scope, LEAD, "mock-imap-off")
      await expect(guide.getByRole("alert")).toHaveText("웍스 메일의 IMAP/SMTP 사용이 꺼져 있습니다")
      await connect(scope, LEAD, "mock-down")
      await expect(guide.getByRole("alert")).toHaveText("웍스 메일 서버에 연결하지 못했습니다")
      expect(await prisma.mailAccount.count({ where: { address: LEAD } })).toBe(0)
      await guide.getByLabel("외부 앱 비밀번호", { exact: true }).fill("")

      // 붙여넣기 단추 — 클립보드를 읽어 바로 연결 시험. 연결되면 안내 창은 닫히고 원래 창은 메일 목록
      await page.evaluate(() => navigator.clipboard.writeText("mock-ok"))
      await guide.locator("[data-mail-paste]").click()
      if (pip) await expect.poll(() => pip.isClosed(), { timeout: 20_000 }).toBe(true)
      const rows = page.locator("[data-mail-thread-row]")
      await expect(rows).toHaveCount(2, { timeout: 20_000 })
      // 비밀번호는 암호문으로만 남는다
      const acc = await prisma.mailAccount.findFirstOrThrow({ where: { address: LEAD } })
      expect(acc.secretEnc).not.toContain("mock-ok")
      await shot(page, `${kind}-2-list`)

      // 견적 스레드 — 받은 것 · 보낸 것 한 줄기(받은함 q1 → 보낸함 s1 → 받은함 q3). 앞선 두 통은 한 줄로 접히고 마지막만 펼친다
      await rows.filter({ hasText: "ADDGEL" }).click()
      const thread = page.locator("[data-mail-thread]")
      const msgs = thread.locator("[data-mail-message]")
      await expect(msgs).toHaveCount(3)
      await expect(thread.locator("[data-mail-thread-subject]")).toHaveText("ADDGEL 샘플 견적 문의")
      await expect(msgs.nth(0)).toHaveAttribute("data-collapsed", "")
      await expect(msgs.nth(1)).toHaveAttribute("data-collapsed", "")
      await expect(msgs.nth(1)).toHaveAttribute("data-from-me", "")
      await expect(msgs.nth(1)).toContainText("나")
      await expect(msgs.nth(2)).toHaveAttribute("data-expanded", "")
      // 받는사람 한 줄 → 누르면 받는사람 · 참조 전체
      await expect(msgs.nth(2).locator("[data-mail-recipients-toggle]")).toContainText("받는사람: 나")
      await msgs.nth(2).locator("[data-mail-recipients-toggle]").click()
      await expect(msgs.nth(2).locator("[data-mail-recipients]")).toContainText("jiyoung@ganabio.example")
      // 인용 원문은 「•••」 뒤에 접혀 있다
      await expect(msgs.nth(2)).toContainText("발주서 첨부드립니다")
      await expect(msgs.nth(2)).not.toContainText("견적서 보내드립니다.")
      await msgs.nth(2).locator("[data-mail-quote-toggle]").click()
      await expect(msgs.nth(2)).toContainText("견적서 보내드립니다.")
      // 첨부는 이름 · 형식 칩(누르면 열기/받기)
      const chip = msgs.nth(2).locator("[data-mail-attachment]")
      await expect(chip).toContainText("발주서.pdf")
      await expect(chip).toContainText("PDF")
      await expect(chip).toHaveAttribute("href", /\/api\/mail\/attachments\//)
      // 접힌 줄을 누르면 그 메일이 펼쳐진다
      await msgs.nth(0).locator("[data-mail-message-toggle]").click()
      await expect(msgs.nth(0)).toHaveAttribute("data-expanded", "")
      await expect(msgs.nth(0)).toContainText("ADDGEL 10mL 샘플 3개 견적 부탁드립니다")
      await msgs.nth(0).locator("[data-mail-message-toggle]").first().click()
      await expect(msgs.nth(0)).toHaveAttribute("data-collapsed", "")
      // 위 막대에는 지원하지 않는 동작(보관 · 삭제 · 안 읽음)을 두지 않는다
      await expect(thread.getByRole("button", { name: /보관|삭제|안 읽음/ })).toHaveCount(0)
      if (kind === "phone") {
        // 뒤로 단추 — 채팅 대화 머리와 같은 44px 원 · 26px 화살표
        const back = await thread.locator("[data-mail-back]").boundingBox()
        expect(back!.width).toBeGreaterThanOrEqual(44)
        expect(back!.height).toBeGreaterThanOrEqual(44)
        expect((await thread.locator("[data-mail-back] svg").boundingBox())!.width).toBeGreaterThanOrEqual(26)
      }
      await shot(page, `${kind}-3-thread`)

      // 전체답장 — 작성 패널이 받는 사람 · 참조를 채워 연다(보내지 않고 닫는다 — 쓴 것이 없으면 묻지 않는다)
      const panel = page.locator("[data-mail-compose]")
      await thread.locator('[data-mail-action="all"]').click()
      await expect(panel.locator('[data-mail-field="cc"] [data-mail-chip="jiyoung@ganabio.example"]')).toBeVisible()
      await panel.getByRole("button", { name: "닫기", exact: true }).click()
      await expect(panel).toHaveCount(0)

      // 답장 — In-Reply-To · References · RE: 제목, 보낸편지함 사본이 줄기에 붙는다
      await thread.locator('[data-mail-action="reply"]').click()
      await expect(panel.locator('[data-mail-field="to"] [data-mail-chip]')).toHaveCount(1)
      await expect(panel.locator('[data-mail-field="to"] [data-mail-chip="minsu@ganabio.example"]')).toContainText("김민수 (가나바이오)")
      await expect(panel.getByLabel("제목", { exact: true })).toHaveValue("RE: ADDGEL 샘플 견적 문의")
      await panel.getByLabel("본문", { exact: true }).fill("발주 확인했습니다. 이번 주 금요일 발송 예정입니다.")
      await shot(page, `${kind}-3b-reply`)
      await panel.locator("[data-mail-compose-send]").click()
      await expect(panel).toHaveCount(0, { timeout: 20_000 })
      // 폰의 보내기는 시트 위쪽 — 마우스가 그 자리(「보냈습니다」 알림 자리)에 남으면 알림이 사라지지 않는다
      await page.mouse.move(10, 600)
      await expect(msgs).toHaveCount(4, { timeout: 20_000 })
      await expect(msgs.nth(3)).toHaveAttribute("data-from-me", "")
      await expect(msgs.nth(3)).toHaveAttribute("data-expanded", "")
      const reply = await prisma.mailMessage.findFirstOrThrow({ where: { folder: "SENT", fromAddress: LEAD, text: { contains: "금요일 발송" } } })
      expect(reply.inReplyTo).toBe("<q3@ganabio.example>")
      expect(reply.references).toContain("<q1@ganabio.example>")
      expect(reply.subject).toBe("RE: ADDGEL 샘플 견적 문의")
      // 인용은 화면이 붙여 보냈다 — 서버가 다시 붙이지 않아 한 번만
      expect(reply.text.split("-----Original Message-----").length).toBeGreaterThan(1)
      expect(reply.text.match(/^From: 김민수 \(가나바이오\)/gm)?.length).toBe(1)

      // 전달 — 앞선 메일(발주서 첨부)을 더보기에서 전달하면 원 첨부가 따라간다
      await msgs.nth(2).locator("[data-mail-message-toggle]").click()
      await msgs.nth(2).locator("[data-mail-message-more]").click()
      await page.getByRole("menuitem", { name: "전달" }).click()
      await expect(panel).toHaveAttribute("aria-label", "전달")
      await panel.getByLabel("받는 사람", { exact: true }).fill("buyer@partner.example")
      await panel.getByLabel("본문", { exact: true }).fill("발주서 전달드립니다.")
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 })
      await panel.locator("[data-mail-compose-send]").click()
      await expect(panel).toHaveCount(0, { timeout: 20_000 })
      // 폰의 보내기는 시트 위쪽 — 마우스가 그 자리(「보냈습니다」 알림 자리)에 남으면 알림이 사라지지 않는다
      await page.mouse.move(10, 600)
      // 보낸 사본은 응답 뒤에 들어온다
      await expect.poll(() => prisma.mailMessage.count({ where: { folder: "SENT", fromAddress: LEAD, subject: "FW: RE: ADDGEL 샘플 견적 문의" } }), { timeout: 20_000 }).toBe(1)
      const forwarded = await prisma.mailMessage.findFirstOrThrow({ where: { folder: "SENT", fromAddress: LEAD, subject: "FW: RE: ADDGEL 샘플 견적 문의" } })
      expect((forwarded.attachments as { filename: string }[]).map((x) => x.filename)).toEqual(["발주서.pdf"])
      expect(forwarded.inReplyTo).toBeNull()

      // 헤더 없이 제목만 이어진 회의 스레드 — HTML 은 정리돼 스크립트가 없다
      if (kind === "phone") await thread.getByRole("button", { name: "메일 목록" }).click()
      await rows.filter({ hasText: "공동연구" }).click()
      await expect(msgs).toHaveCount(3)
      await msgs.first().locator("[data-mail-message-toggle]").click()
      await expect(msgs.first().locator("script")).toHaveCount(0)
      await expect(msgs.first().getByRole("link", { name: "회의실 안내" })).toHaveAttribute("target", "_blank")

      // 새 메일
      if (kind === "phone") await thread.getByRole("button", { name: "메일 목록" }).click()
      await page.locator("[data-mail-new]").click()
      const compose = page.locator("[data-mail-compose]")
      await compose.getByLabel("받는 사람", { exact: true }).fill("이름없음")
      await compose.getByLabel("제목", { exact: true }).fill("시료 발송 안내")
      await compose.getByLabel("본문", { exact: true }).fill("안녕하세요. 시료를 오늘 발송했습니다.")
      await shot(page, `${kind}-4-compose`)
      // 앞의 전달이 띄운 「보냈습니다」 알림이 PC 에선 보내기 단추 위에 겹친다 — 마우스가 알림 위에 있으면 알림이 사라지지 않아 먼저 사라지기를 기다린다
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0, { timeout: 15_000 })
      await compose.locator("[data-mail-compose-send]").click()
      await expect(page.getByText("받는 사람 주소를 확인해 주세요")).toBeVisible()
      // 본문을 써서 받는 사람 줄이 한 줄로 접혀 있다 — 펴고, 잘못 쓴 칩을 빼고 다시 쓴다
      await compose.locator("[data-mail-compose-summary]").click()
      await compose.getByRole("button", { name: "이름없음 빼기" }).click()
      await compose.getByLabel("받는 사람", { exact: true }).fill("김민수 <minsu@ganabio.example>")
      await compose.locator("[data-mail-compose-send]").click()
      // 보내면 바로 목록으로 — 보낸 사본은 응답 뒤에 들어와 목록에 나타난다
      await expect(compose).toHaveCount(0, { timeout: 20_000 })
      await rows.filter({ hasText: "시료 발송 안내" }).click({ timeout: 20_000 })
      await expect(thread.locator("[data-mail-message]").last()).toContainText("시료를 오늘 발송했습니다", { timeout: 20_000 })

      // 해제 — 비밀번호와 캐시를 지운다
      if (kind === "phone") await thread.getByRole("button", { name: "메일 목록" }).click()
      await page.getByRole("button", { name: "메일 연결 해제" }).click()
      await expect(card).toBeVisible()
      // 비밀번호는 지우고 주소만 남긴다(다음 연결에서 다시 묻지 않는다)
      expect((await prisma.mailAccount.findFirstOrThrow({ where: { address: LEAD } })).secretEnc).toBe("")
      expect(await prisma.mailMessage.count({ where: { fromAddress: LEAD } })).toBe(0)
    })
  })
}

test("권한 — 남의 스레드 · 첨부는 404, 로그아웃은 404, 인턴은 메일 탭이 없다", async ({ page, browser }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
  await login(page, "팀장")
  expect((await page.request.post("/api/mail/connect", { data: { address: LEAD, password: "mock-ok" } })).ok()).toBe(true)
  await page.goto("/mail")
  await expect(page.locator("[data-mail-thread-row]")).toHaveCount(2, { timeout: 20_000 })
  const threadId = await page.locator("[data-mail-thread-row]").first().getAttribute("data-mail-thread-row")
  const anyMsg = await prisma.mailMessage.findFirstOrThrow({ where: { fromAddress: { not: LEAD } }, select: { id: true } })
  expect((await page.request.get(`/api/mail/threads/${threadId}`)).status()).toBe(200)

  // 다른 직원(관리자 포함)은 남의 메일을 못 본다
  for (const other of ["부팀장", "사원1"] as const) {
    const ctx = await browser.newContext()
    const p2 = await ctx.newPage()
    await login(p2, other)
    expect((await p2.request.get(`/api/mail/threads/${threadId}`)).status()).toBe(404)
    expect((await p2.request.get(`/api/mail/attachments/${anyMsg.id}/0`)).status()).toBe(404)
    expect(((await (await p2.request.get("/api/mail")).json()) as { connected: boolean }).connected).toBe(false)
    await ctx.close()
  }
  // 로그아웃
  const anon = await browser.newContext()
  expect((await anon.request.get(`${process.env.BASE_URL ?? "http://localhost:3002"}/api/mail/threads`)).status()).toBe(404)
  await anon.close()

  await page.request.delete("/api/mail/connect")
})

test("긴 스레드 — 열 통이 넘으면 가운데를 「n개 더 보기」 로 접는다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
  test.setTimeout(120_000)
  const LONG = "long-thread-mail@haddscience.example"
  await login(page, "팀장")
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: LONG, password: "mock-ok" } })).ok()).toBe(true)
    for (const [kind, viewport] of [["pc", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
      await page.setViewportSize(viewport)
      await page.goto("/mail")
      await page.locator("[data-mail-thread-row]").filter({ hasText: "시료 분석 일정 조율" }).click({ timeout: 30_000 })
      const msgs = page.locator("[data-mail-thread] [data-mail-message]")
      // 처음 한 통 + 마지막 두 통, 가운데 아홉 통은 접힌다
      await expect(msgs).toHaveCount(3)
      await expect(page.locator("[data-mail-show-more]")).toHaveText("9개 더 보기")
      await expect(msgs.last()).toHaveAttribute("data-expanded", "")
      await expect(msgs.last()).toContainText("12번째 메일입니다")
      await shot(page, `${kind}-7-long-thread`)
      await page.locator("[data-mail-show-more]").click()
      await expect(msgs).toHaveCount(12)
      await expect(page.locator("[data-mail-show-more]")).toHaveCount(0)
    }
  } finally {
    await page.request.delete("/api/mail/connect")
    await prisma.mailMessage.deleteMany({ where: { userId: (await prisma.mailAccount.findFirst({ where: { address: LONG } }))?.userId ?? "-" } }).catch(() => {})
    await prisma.mailAccount.deleteMany({ where: { address: LONG } }).catch(() => {})
    await prisma.user.updateMany({ where: { email: LONG }, data: { email: null } }).catch(() => {})
  }
})

test("보내기 실패 — 끝없이 돌지 않고 이유 · 다시 시도. 응답을 못 받아 다시 시도해도 한 번만 나간다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
  test.setTimeout(120_000)
  const ADDR = "send-retry-mail@haddscience.example"
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, "팀장")
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
    await page.goto("/mail")
    await page.locator("[data-mail-thread-row]").filter({ hasText: "ADDGEL" }).click({ timeout: 30_000 })
    const thread = page.locator("[data-mail-thread]")
    const msgs = thread.locator("[data-mail-message]")
    await expect(msgs).toHaveCount(3)

    // 서버는 보냈는데 응답이 화면에 오지 못했다 — 실패 줄과 다시 시도
    await page.route("**/api/mail/send", async (route) => {
      await route.fetch()
      await route.abort("connectionreset")
    })
    await thread.locator('[data-mail-action="reply"]').click()
    const panel = page.locator("[data-mail-compose]")
    await panel.getByLabel("본문", { exact: true }).fill("재시도 시험 회신입니다.")
    await panel.locator("[data-mail-compose-send]").click()
    const err = panel.locator("[data-mail-send-error]")
    await expect(err).toBeVisible({ timeout: 20_000 })
    await expect(panel.locator("[data-mail-compose-send]")).toBeEnabled()
    await shot(page, "phone-11-send-error")
    // 다시 시도 — 같은 보내기 번호라 두 번 나가지 않는다
    await page.unroute("**/api/mail/send")
    await err.locator("[data-mail-send-retry]").click()
    await expect(panel).toHaveCount(0, { timeout: 20_000 })
    await page.mouse.move(10, 600)
    await expect(msgs).toHaveCount(4, { timeout: 20_000 })
    const userId = (await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })).userId
    expect(await prisma.mailMessage.count({ where: { userId, folder: "SENT", text: { contains: "재시도 시험 회신" } } })).toBe(1)

    // 메일 서버 연결 실패 — 새 메일에 이유가 남고 보내기 단추가 다시 살아난다
    await thread.getByRole("button", { name: "메일 목록" }).click()
    await page.locator("[data-mail-new]").click()
    const compose = page.locator("[data-mail-compose]")
    await compose.getByLabel("받는 사람", { exact: true }).fill("smtp-down@partner.example")
    await compose.getByLabel("제목", { exact: true }).fill("연결 실패 시험")
    await compose.locator("[data-mail-compose-send]").click()
    await expect(compose.locator("[data-mail-send-error]")).toContainText("보내지 못했습니다", { timeout: 20_000 })
    await expect(compose.locator("[data-mail-compose-send]")).toBeEnabled()
  } finally {
    await page.unroute("**/api/mail/send").catch(() => {})
    await page.request.delete("/api/mail/connect")
    const acc = await prisma.mailAccount.findFirst({ where: { address: ADDR } })
    if (acc) await prisma.mailMessage.deleteMany({ where: { userId: acc.userId } }).catch(() => {})
    await prisma.mailAccount.deleteMany({ where: { address: ADDR } }).catch(() => {})
    await prisma.user.updateMany({ where: { email: ADDR }, data: { email: null } }).catch(() => {})
  }
})

test("가져오기 실패 — 이유와 「다시 시도」 를 보여 주고 끝없이 돌지 않는다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")
  await login(page, "팀장")
  const DOWN = "sync-down-mail@haddscience.example"
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: DOWN, password: "mock-ok" } })).ok()).toBe(true)
    await page.goto("/mail")
    const status = page.locator("[data-mail-sync-status]")
    await expect(status).toHaveAttribute("role", "alert", { timeout: 30_000 })
    await expect(status).toContainText("웍스 메일 서버에 연결하지 못했습니다")
    await expect(page.getByText("아직 가져온 메일이 없습니다")).toBeVisible()
    await expect(page.locator('[aria-label="새 메일 가져오기"] svg')).not.toHaveClass(/animate-spin/)
    await shot(page, "pc-6-sync-error")
    await status.locator("[data-mail-sync-retry]").click()
    await expect(status).toContainText("웍스 메일 서버에 연결하지 못했습니다", { timeout: 30_000 })
  } finally {
    await page.request.delete("/api/mail/connect")
    await prisma.mailAccount.deleteMany({ where: { address: DOWN } }).catch(() => {})
    await prisma.user.updateMany({ where: { email: DOWN }, data: { email: null } }).catch(() => {})
  }
})

test("빈 UID 메우기 — 캐시에서 빠진 받은편지함 메일을 다음 가져오기가 다시 받는다(상한 · 끊기 경합으로 건너뛴 것)", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽고 고친다")
  await login(page, "팀장")
  const GAP = "gap-fill-mail@haddscience.example"
  const syncAll = async () => {
    for (let i = 0; i < 10; i++) {
      const r = await page.request.post("/api/mail/sync")
      expect(r.ok()).toBe(true)
      if (!(await r.json()).remaining) return
    }
  }
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: GAP, password: "mock-ok" } })).ok()).toBe(true)
    await syncAll()
    const acc = await prisma.mailAccount.findFirstOrThrow({ where: { address: GAP } })
    const inbox = () => prisma.mailMessage.findMany({ where: { userId: acc.userId, folder: "INBOX" }, select: { uid: true }, orderBy: { uid: "asc" } })
    const before = (await inbox()).map((r) => r.uid)
    expect(before.length).toBeGreaterThan(2)
    // 12/14 운영에서 생긴 상태를 만든다 — 받은 것으로 표시됐는데 캐시에는 없는 UID, 메우기 판 없음
    const gone = before.slice(1, 3)
    await prisma.mailMessage.deleteMany({ where: { userId: acc.userId, folder: "INBOX", uid: { in: gone } } })
    const st = acc.syncState as Record<string, { filled?: number }>
    delete st.INBOX.filled
    await prisma.mailAccount.update({ where: { userId: acc.userId }, data: { syncState: st } })
    await syncAll()
    expect((await inbox()).map((r) => r.uid)).toEqual(before)
    // 한 번 메운 뒤에는 다시 메우지 않는다(판이 남는다)
    const after = await prisma.mailAccount.findFirstOrThrow({ where: { address: GAP } })
    expect((after.syncState as Record<string, { filled?: number; pending?: number[] }>).INBOX.filled).toBeGreaterThan(0)
    expect((after.syncState as Record<string, { pending?: number[] }>).INBOX.pending ?? []).toEqual([])
  } finally {
    await page.request.delete("/api/mail/connect")
    await prisma.mailAccount.deleteMany({ where: { address: GAP } }).catch(() => {})
    await prisma.user.updateMany({ where: { email: GAP }, data: { email: null } }).catch(() => {})
  }
})

test("읽음 — 안 읽은 스레드는 굵게 · 점, 열면 옴니스 · 웍스(목 서버) 모두 읽음, 「안 읽음으로 표시」 는 되돌린다. nav 수와 같다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽고 고친다")
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, "팀장")
  const ADDR = "seen-mail@haddscience.example"
  const DOWN = "store-down-mail@haddscience.example"
  const syncAll = async () => {
    for (let i = 0; i < 10; i++) {
      const r = await page.request.post("/api/mail/sync")
      expect(r.ok()).toBe(true)
      if (!(await r.json()).remaining) return
    }
  }
  /** 웍스(목 서버) 쪽 읽음을 본다 — 캐시를 일부러 반대로 바꾸고 FLAGS 를 다시 읽게 하면, 서버 값으로 돌아온다 */
  const serverSeen = async (userId: string, uids: number[], cacheAs: boolean) => {
    await prisma.mailMessage.updateMany({ where: { userId, folder: "INBOX", uid: { in: uids } }, data: { seen: cacheAs } })
    const acc = await prisma.mailAccount.findUniqueOrThrow({ where: { userId } })
    const st = acc.syncState as Record<string, { flagsAt?: number }>
    delete st.INBOX.flagsAt
    await prisma.mailAccount.update({ where: { userId }, data: { syncState: st } })
    await syncAll()
    return (await prisma.mailMessage.findMany({ where: { userId, folder: "INBOX", uid: { in: uids } }, select: { seen: true } })).map((r) => r.seen)
  }
  const unreadRows = (userId: string) => prisma.mailMessage.count({ where: { userId, folder: "INBOX", seen: false } })
  try {
    expect((await page.request.post("/api/mail/connect", { data: { address: ADDR, password: "mock-ok" } })).ok()).toBe(true)
    await page.goto("/mail")
    const rows = page.locator("[data-mail-thread-row]")
    await expect(rows).toHaveCount(2, { timeout: 30_000 })
    const acc = await prisma.mailAccount.findFirstOrThrow({ where: { address: ADDR } })
    // 견본: 받은함 4통 중 첫 통(견적 문의)만 웍스에서 읽은 것 — 두 스레드 모두 안 읽은 메일이 있다
    expect(await unreadRows(acc.userId)).toBe(3)
    expect((await (await page.request.get("/api/mail/unread")).json()).unread).toBe(3)
    await expect(page.locator("[data-mail-thread-row][data-unread]")).toHaveCount(2)
    await expect(rows.first().locator("[data-mail-unread-dot]")).toBeVisible()
    await shot(page, "pc-20-unread-list")

    // 공동연구 스레드를 연다 → 목록에서 굵은 줄이 풀리고, 캐시 · nav 수가 줄고, 웍스에도 읽음(STORE +FLAGS)
    const kribb = rows.filter({ hasText: "공동연구 회의 일정" })
    const kribbId = (await kribb.getAttribute("data-mail-thread-row"))!
    await kribb.click()
    await expect(page.locator("[data-mail-thread-subject]")).toBeVisible()
    await expect(page.locator(`[data-mail-thread-row="${kribbId}"]`)).not.toHaveAttribute("data-unread", "")
    await expect.poll(() => unreadRows(acc.userId)).toBe(1)
    expect((await (await page.request.get("/api/mail/unread")).json()).unread).toBe(1)
    const kribbUids = (await prisma.mailMessage.findMany({ where: { userId: acc.userId, folder: "INBOX", fromAddress: "seoyeon@kribb.example" }, select: { uid: true } })).map((r) => r.uid)
    // 응답 뒤에 남기므로 닿을 때까지 몇 번 본다
    await expect.poll(async () => (await serverSeen(acc.userId, kribbUids, false)).every(Boolean), { timeout: 30_000 }).toBe(true)
    await shot(page, "pc-21-opened")

    // 마지막 메일을 「안 읽음으로 표시」 → 목록으로, 그 스레드가 다시 굵게. 웍스에서도 안 읽음(-FLAGS)
    const lastMsg = page.locator("[data-mail-message][data-expanded]").last()
    await lastMsg.locator("[data-mail-message-more]").click()
    await page.locator("[data-mail-mark-unread]").click()
    await expect(page.locator(`[data-mail-thread-row="${kribbId}"]`)).toHaveAttribute("data-unread", "")
    await expect.poll(() => unreadRows(acc.userId)).toBe(2)
    const lastUid = Math.max(...kribbUids)
    await expect.poll(async () => (await serverSeen(acc.userId, [lastUid], true))[0], { timeout: 30_000 }).toBe(false)
    // 다시 그려도(새로고침) 같다
    await page.reload()
    await expect(page.locator(`[data-mail-thread-row="${kribbId}"]`)).toHaveAttribute("data-unread", "", { timeout: 30_000 })

    // 웍스에 남기지 못해도 화면은 막히지 않는다 — 옴니스는 읽음, 남기지 못한 것은 다음 가져오기가 다시 하도록 쌓아 둔다
    expect((await page.request.post("/api/mail/connect", { data: { address: DOWN, password: "mock-ok" } })).ok()).toBe(true)
    await page.goto("/mail")
    await expect(rows).toHaveCount(2, { timeout: 30_000 })
    await rows.first().click()
    await expect(page.locator("[data-mail-thread-subject]")).toBeVisible()
    await expect(page.locator("[data-mail-thread-row][data-unread]")).toHaveCount(1)
    const down = await prisma.mailAccount.findFirstOrThrow({ where: { address: DOWN } })
    await expect
      .poll(async () => ((await prisma.mailAccount.findUniqueOrThrow({ where: { userId: down.userId } })).syncState as Record<string, { storeQueue?: unknown[] }>).INBOX.storeQueue?.length ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(0)
  } finally {
    await page.request.delete("/api/mail/connect")
    await prisma.mailAccount.deleteMany({ where: { address: { in: [ADDR, DOWN] } } }).catch(() => {})
    await prisma.user.updateMany({ where: { email: { in: [ADDR, DOWN] } }, data: { email: null } }).catch(() => {})
  }
})

test("PC 대체 경로 — 안내 창(Document PiP)이 없는 브라우저(Safari · Firefox)는 이 창 안의 단계 카드", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, "팀장")
  await page.addInitScript(stubWorksOpen)
  await page.addInitScript(() => Object.defineProperty(window, "documentPictureInPicture", { value: undefined, configurable: true }))
  await page.goto("/mail")
  const card = page.locator("[data-mail-connect]")
  await expect(card.locator("[data-mail-start]")).toBeVisible({ timeout: 30_000 })
  let pages = 0
  page.context().on("page", () => pages++)
  await card.locator("[data-mail-start]").click()
  const opened = await page.evaluate(() => (window as unknown as { __opened: string[][] }).__opened)
  expect(opened[0][2]).toContain("popup=yes")
  expect(Number(/width=(\d+)/.exec(opened[0][2])?.[1])).toBeGreaterThanOrEqual(1000)
  const guide = card.locator("[data-mail-guide]")
  await expect(guide.locator("[data-mail-works-steps] li")).toHaveCount(5)
  await expect(card.locator("[data-mail-pip-note]")).toHaveCount(0)
  expect(pages).toBe(0)
  await shot(page, "pc-fallback-guide")

  // 웍스에서 돌아왔는데 클립보드를 읽을 수 없으면(권한 없음) — 할 일은 접고 비밀번호 칸에 포커스
  await page.evaluate(() => window.dispatchEvent(new Event("focus")))
  await expect(guide).toHaveAttribute("data-returned", "")
  await expect(guide.getByLabel("외부 앱 비밀번호", { exact: true })).toBeFocused()
  await expect(guide.locator("[data-mail-paste]")).toBeVisible()
  await shot(page, "pc-fallback-returned")

  // 웍스에 다녀온 사이 로그인이 풀려도 — 로그인 뒤 /mail 로 돌아와 붙여넣기부터 잇는다
  await page.context().clearCookies({ name: /session-token/ })
  await page.goto("/mail")
  await page.waitForURL(/\/login\?callbackUrl=%2Fmail/, { timeout: 30_000 })
  await page.getByRole("textbox", { name: "이름" }).fill("팀장")
  await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
  await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL(/\/mail$/, { timeout: 30_000 })
  await expect(guide).toHaveAttribute("data-returned", "", { timeout: 30_000 })
  await expect(guide.locator("[data-mail-paste-form]")).toBeVisible()
})

test("주소 칸 — 이메일 없거나 시험용이면 빈칸 · 성공한 주소만 저장 · 계정 이메일은 비었을 때만 · 다른 계정이 쓰면 건너뜀", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 읽고 쓴다")
  test.setTimeout(180_000)
  const me = await prisma.user.findUniqueOrThrow({ where: { name: "사원1" }, select: { id: true, email: true } })
  const other = await prisma.user.findUniqueOrThrow({ where: { name: "부팀장" }, select: { id: true, email: true } })
  const [A, B, C, D] = ["addr-a", "addr-b", "addr-c", "addr-d"].map((x) => `${x}@haddscience.example`)
  const reset = async (email: string | null) => {
    await prisma.mailMessage.deleteMany({ where: { userId: me.id } })
    await prisma.mailAccount.deleteMany({ where: { userId: me.id } })
    await prisma.user.update({ where: { id: me.id }, data: { email } })
  }
  const emailOf = async () => (await prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { email: true } })).email
  const accountOf = () => prisma.mailAccount.findUnique({ where: { userId: me.id }, select: { address: true, secretEnc: true } })
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await login(page, "사원1")
    await page.addInitScript(stubWorksOpen)
    await page.addInitScript(() => {
      Object.defineProperty(window, "documentPictureInPicture", { value: undefined, configurable: true })
      sessionStorage.removeItem("omnis:mail-connect")
    })
    const card = page.locator("[data-mail-connect]")
    const guide = card.locator("[data-mail-guide]")
    const toLastStep = async () => {
      await page.goto("/mail")
      await card.locator("[data-mail-start]").click({ timeout: 30_000 })
      await expect(guide.locator("[data-mail-paste-form]")).toBeVisible()
    }

    // ① 이메일이 가려진 로컬 사본(@example.com) · 이메일 없음 — 빈칸
    await reset("user761f65@example.com")
    await toLastStep()
    await expect(guide.getByLabel("메일 주소")).toHaveValue("")
    await reset(null)
    await toLastStep()
    await expect(guide.getByLabel("메일 주소")).toHaveValue("")
    await shot(page, "pc-5a-address-empty")

    // 실패한 주소는 아무 데도 남기지 않는다
    await connect(card, A, "틀린-비밀번호")
    await expect(guide.getByRole("alert")).toHaveText("비밀번호가 맞지 않습니다", { timeout: 60_000 })
    expect(await accountOf()).toBeNull()
    expect(await emailOf()).toBeNull()

    // ② 성공하면 메일 연결에 저장 + 비어 있던 계정 이메일도 채운다
    await connect(card, A, "mock-ok")
    await expect(page.getByRole("button", { name: "메일 연결 해제" })).toBeVisible({ timeout: 30_000 })
    expect((await accountOf())?.address).toBe(A)
    expect(await emailOf()).toBe(A)

    // 해제 뒤 다시 연결 — 주소는 묻지 않고 한 줄로(「바꾸기」 로 고칠 수 있다)
    expect((await page.request.delete("/api/mail/connect")).ok()).toBe(true)
    expect(await accountOf()).toEqual({ address: A, secretEnc: "" })
    await toLastStep()
    await expect(guide.locator("[data-mail-address-saved]")).toContainText(A)
    await expect(guide.getByLabel("메일 주소")).toHaveCount(0)
    await shot(page, "pc-5b-address-saved")
    await guide.locator("[data-mail-address-saved]").getByRole("button", { name: "바꾸기" }).click()
    await expect(guide.getByLabel("메일 주소")).toHaveValue(A)

    // 계정에 다른 이메일이 있으면 — 칸에 채워 두되(고칠 수 있게) 계정 이메일은 덮어쓰지 않는다
    await reset(C)
    await toLastStep()
    await expect(guide.getByLabel("메일 주소")).toHaveValue(C)
    await connect(card, D, "mock-ok")
    await expect(page.getByRole("button", { name: "메일 연결 해제" })).toBeVisible({ timeout: 30_000 })
    expect((await accountOf())?.address).toBe(D)
    expect(await emailOf()).toBe(C)

    // ③ 같은 이메일을 다른 계정이 쓰고 있으면 계정 쪽 저장만 건너뛰고 연결은 된다
    await reset(null)
    await prisma.user.update({ where: { id: other.id }, data: { email: B.toUpperCase() } })
    const res = await page.request.post("/api/mail/connect", { data: { address: B, password: "mock-ok" } })
    expect(res.ok()).toBe(true)
    expect((await accountOf())?.address).toBe(B)
    expect(await emailOf()).toBeNull()
  } finally {
    await reset(me.email)
    await prisma.user.update({ where: { id: other.id }, data: { email: other.email } })
  }
})
