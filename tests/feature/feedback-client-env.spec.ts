/**
 * 문의 · 의견에 사용 환경이 함께 남는다(2026-12-09 기능 요청) — 기기 · OS · 브라우저 · 뷰포트 · 설치 앱 여부 · 앱 커밋.
 * 지키는 것: 폰(390px)에서 보내면 뷰포트가 390 으로 남고, 관리자 기능 요청 목록에 「사용 환경」 한 줄이 보인다.
 * 지키는 것: 화면이 IP · 위치 · UA 원문을 실어 보내도 저장되지 않는다(lib/client-env.ts 허용 목록).
 */
import { expect, test } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { quickLogin } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 읽는다")

test.describe("문의 · 의견 사용 환경", { tag: "@mobile" }, () => {
  test("폰에서 보내면 환경이 남고, 관리자 목록에 보이며, IP · 위치는 버린다", async ({ page, browser }) => {
    const prisma = new PrismaClient()
    const marker = `환경시험 ${Date.now()}`
    try {
      await page.addInitScript(() => {
        localStorage.setItem("omnis:nudge-off:install", "1")
        localStorage.setItem("omnis:nudge-off:push", "1")
      })
      await quickLogin(page, "사원1")
      await page.goto("/settings?tab=info")
      await page.locator("[data-feedback-open]").click()
      const dialog = page.getByRole("dialog", { name: "문의·의견 보내기" })
      await dialog.getByRole("radio", { name: "불편 · 오류" }).click()
      await dialog.getByRole("textbox", { name: "내용" }).fill(`${marker}\n말풍선이 화면 밖으로 나가요`)
      await dialog.getByRole("button", { name: "보내기" }).click()
      await expect(page.getByText("보냈습니다")).toBeVisible()

      const row = await prisma.featureRequest.findFirstOrThrow({ where: { title: { contains: marker } }, include: { entries: true } })
      const env = row.entries[0].env as Record<string, unknown>
      expect(env.viewport).toMatch(/^390x\d+$/)
      expect(env.screen).toMatch(/^\d+x\d+$/)
      expect(env.dpr).toBe(3)
      expect(env.pwa).toBe(false)
      expect(env.surface).toBe("web")
      expect(typeof env.device).toBe("string")
      expect(typeof env.browser).toBe("string")
      expect(Object.keys(env).sort()).toEqual(expect.arrayContaining(["browser", "device", "dpr", "pwa", "screen", "surface", "viewport"]))

      // 화면이 허용 목록 밖의 값을 실어도 저장하지 않는다
      const res = await page.request.post("/api/feedback", {
        data: { kind: "bug", text: `${marker}-api`, env: { device: "폰", viewport: "390x844", ip: "203.0.113.7", location: { lat: 37.2 }, userAgent: "Mozilla/5.0 원문" } },
      })
      expect(res.status()).toBe(200)
      const api = await prisma.featureRequest.findFirstOrThrow({ where: { title: { contains: `${marker}-api` } }, include: { entries: true } })
      expect(api.entries[0].env).toEqual({ device: "폰", viewport: "390x844" })

      // 관리자 목록 — 「사용 환경」 한 줄
      const admin = await browser.newPage({ viewport: { width: 1280, height: 860 } })
      await quickLogin(admin, "팀장")
      await admin.goto("/settings/feature-requests")
      const item = admin.locator("li", { hasText: marker }).filter({ has: admin.locator("[data-feature-env]") }).first()
      await expect(item.locator("[data-feature-env]")).toContainText(/사용 환경: .*뷰포트 390x\d+/)
      await expect(admin.locator("[data-feature-env]", { hasText: "203.0.113.7" })).toHaveCount(0)
      await admin.close()
    } finally {
      await prisma.featureRequest.deleteMany({ where: { title: { contains: marker } } })
      await prisma.$disconnect()
    }
  })
})
