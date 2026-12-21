/**
 * 화면 안내 설명창이 보이는 화면 안에 들어오는가 — 뷰포트 여러 개 × 인턴 7장면.
 *
 * 2026-12-14 시험인턴3: iOS 메일 앱의 인앱 브라우저(Safari 뷰)에서 2/7 「옴니스와 함께 업무를 시작해보세요」
 * 설명창이 아래 도구막대 밑으로 빠져 본문과 다음 · 이전 단추가 잘렸다. 설명창 자리를 안내 화면 높이(100svh)로만
 * 잡아서다. 지금은 보이는 높이(visualViewport) · 안전 영역 안에 두고, 넘치면 설명창 안에서 읽을 거리만 스크롤한다.
 *
 * 「인앱」 뷰포트는 도구막대가 페이지 위에 떠 있는 상태를 흉내 낸다 — 안내 화면을 보이는 높이보다 120px 길게 늘인다.
 */
import { expect, test, type Page } from "@playwright/test"
import { hashSync } from "bcryptjs"
import { randomUUID } from "node:crypto"
import { PrismaClient } from "../../generated/prisma/client"
import { hideSurveyBanner } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
const prisma = new PrismaClient()

// 인턴 장면 — 아카이브(/omnis)는 인턴이 못 여는 화면이라 빠진다(tour-stops.ts tourStopsFor). 설문 장면은 시험에서 전원에게 열린다(CI AI_SURVEY_ALLOW_USER_IDS=*)
const STOPS = ["social", "create-task", "write-doc", "tasks", "calendar", "chat-updates", "survey"] as const

const VIEWPORTS = [
  { name: "인앱 낮은 폰 390x560", width: 390, height: 560 },
  { name: "인앱 낮은 폰 375x500", width: 375, height: 500 },
  { name: "인앱 도구막대가 위에 뜬 폰 390x664(+120)", width: 390, height: 664, overlay: 120 },
  { name: "일반 폰 390x844", width: 390, height: 844 },
  { name: "PC 1280x800", width: 1280, height: 800 },
] as const

test.describe("화면 안내 설명창 — 보이는 화면 안", { tag: ["@onboarding"] }, () => {
  test.skip(!LOCAL_DB, "시험 DB 에 인턴 계정을 만들어 쓴다")
  test.describe.configure({ mode: "serial" })
  test.setTimeout(120_000)

  let id = ""
  let name = ""
  const password = randomUUID()

  test.beforeEach(async () => {
    name = `안내맞춤${randomUUID().slice(0, 6)}`
    const user = await prisma.user.create({
      data: { name, role: "INTERN", position: "인턴", passwordHash: hashSync(password, 4) },
    })
    id = user.id
  })
  test.afterEach(async () => {
    if (id) await prisma.user.delete({ where: { id } }).catch(() => {})
  })
  test.afterAll(async () => {
    await prisma.$disconnect()
  })

  async function login(page: Page) {
    await hideSurveyBanner(page)
    await page.addInitScript(() => {
      localStorage.setItem("omnis:nudge-off:install", "1")
      localStorage.setItem("omnis:nudge-off:push", "1")
    })
    await page.goto("/login")
    await page.getByRole("textbox", { name: "이름", exact: true }).fill(name)
    await page.getByRole("button", { name: "비밀번호로 로그인" }).click()
    await page.getByRole("textbox", { name: "비밀번호", exact: true }).fill(password)
    await page.getByRole("button", { name: "로그인", exact: true }).click()
    await page.waitForURL("**/chat", { timeout: 20_000 })
  }

  /** 설명창 전체 · 이전 · 다음 단추가 보이는 화면(visualViewport) 안에 있고, 단추 가운데를 누르면 그 단추가 받는다 */
  async function cardFits(page: Page) {
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const card = document.querySelector<HTMLElement>(".spotlight-card")
            const prev = document.querySelector<HTMLElement>('.spotlight-controls button[aria-label="이전 안내"]')
            const next = document.querySelector<HTMLElement>(".spotlight-next")
            if (!card || !prev || !next) return "설명창 · 단추 중 없는 것이 있다"
            const vv = window.visualViewport
            const top = vv?.offsetTop ?? 0
            const bottom = top + (vv?.height ?? innerHeight)
            const c = card.getBoundingClientRect()
            const inside = (r: DOMRect) => r.top >= top - 0.5 && r.bottom <= bottom + 0.5 && r.left >= -0.5 && r.right <= innerWidth + 0.5
            const reachable = (button: HTMLElement) => {
              const r = button.getBoundingClientRect()
              const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
              return inside(r) && !!hit && button.contains(hit)
            }
            const result = { card: inside(c), prev: reachable(prev), next: reachable(next) }
            return result.card && result.prev && result.next
              ? "ok"
              : JSON.stringify({ ...result, c: [Math.round(c.top), Math.round(c.bottom)], view: [top, bottom] })
          }),
        { message: "설명창이 보이는 화면 안에 있다" },
      )
      .toBe("ok")
  }

  for (const vp of VIEWPORTS) {
    test(`${vp.name} — 7장면 모두 설명창과 이전 · 다음 단추가 보인다`, async ({ page }, info) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      if ("overlay" in vp) {
        // 인앱 Safari 뷰처럼 안내 화면(100svh)이 보이는 높이보다 길다 — 아래 도구막대가 그 위에 떠 있다
        await page.addInitScript((extra) => {
          const style = document.createElement("style")
          style.textContent = `.omnis-tour-surface { height: calc(var(--app-vh) + ${extra}px) !important; }`
          document.addEventListener("DOMContentLoaded", () => document.head.appendChild(style))
        }, vp.overlay)
      }
      await page.clock.install()
      await login(page)
      for (const [i, stop] of STOPS.entries()) {
        await expect(page.locator("[data-tour-stop]")).toHaveAttribute("data-tour-stop", stop)
        await expect(page.getByText(`OMNIS GUIDE · ${i + 1} / ${STOPS.length}`)).toBeVisible()
        await page.clock.runFor(1500)
        // 시연 장면은 그 화면(/chat/new)에 도착해 시연 층이 그려진 뒤에 잰다 — 첫 컴파일이 느린 dev 서버에서 앞질러 재지 않게
        // 시계를 멈춰 두었으니(자리 재기도 requestAnimationFrame) 조금씩 돌리며 기다린다
        if (stop === "create-task" || stop === "write-doc") {
          const demo = page.locator(`[data-tour-demo="${stop}"]`)
          for (let t = 0; t < 40 && !(await demo.isVisible()); t++) {
            await page.waitForTimeout(250)
            await page.clock.runFor(100)
          }
          await expect(demo).toBeVisible()
        }
        // 고치기 전 · 뒤 비교용 — 단언 앞에서 찍는다
        await page.screenshot({ animations: "disabled", path: info.outputPath(`${i + 1}-${stop}.png`) })
        await cardFits(page)
        // 넘치면 설명창 안에서만 스크롤한다 — 단추 줄은 읽을 거리 칸 밖에 있다
        expect(await page.locator(".spotlight-card-body .spotlight-controls").count()).toBe(0)
        if (i < STOPS.length - 1) await page.locator(".spotlight-next").click()
      }
      await page.getByRole("button", { name: "안내 마치기", exact: true }).click()
      await expect(page.locator(".omnis-tour-surface")).toHaveCount(0)
    })
  }
})
