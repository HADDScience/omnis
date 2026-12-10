// 회사 정보 탭(/omnis) — 옴니스 코어에 등록된 모든 유형을 유형 정의의 칸 그대로 본다.
// 유형 고르기 → 목록(칸 = 열 · 정렬 · 거르기) → 한 건 상세(모든 칸 · 이력 · 근거). 회의록은 전용 화면으로만 잇는다.
// 읽기 층 권한(음성 권한 표)은 단위 시험 lib/objects/read.test.ts 가 같은 함수로 본다.
import { randomBytes } from "node:crypto"
import { test, expect } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { OBJECT_TYPES } from "../../lib/objects"
import { MEETING_SCREEN } from "../../lib/company-info"
import { login } from "./_setup"
import { gotoTab, resetArchiveTabs } from "./_actions"

const prisma = new PrismaClient()
const MARK = `ZQ-CI-${randomBytes(3).toString("hex")}`

test.describe("회사 정보 탭", { tag: "@archive" }, () => {
  test.beforeAll(async () => {
    await prisma.companyRecord.createMany({
      data: [
        { dedupeKey: `${MARK}-a`, kind: "AWARD", title: `${MARK} 수상`, organizer: "주최 기관", startsOn: new Date("2026-11-03T00:00:00Z"), source: "옴니스", note: "비고 한 줄" },
        { dedupeKey: `${MARK}-b`, kind: "FORUM", title: `${MARK} 포럼`, startsOn: new Date("2026-10-01T00:00:00Z"), source: "옴니스" },
      ],
    })
  })
  test.afterAll(async () => {
    await prisma.companyRecord.deleteMany({ where: { dedupeKey: { startsWith: MARK } } })
    await prisma.$disconnect()
  })
  test.beforeEach(async ({ page }) => {
    await login(page, "팀장")
  })

  test("아카이브 탭 → 회사 정보 — 등록 유형이 모두 보이고, 회의록은 전용 화면으로 잇는다", async ({ page }) => {
    await resetArchiveTabs(page)
    await gotoTab(page, "아카이브")
    await expect(page).toHaveURL(/\/omnis$/)
    const types = page.getByRole("navigation", { name: "유형" })
    for (const t of OBJECT_TYPES) await expect(types.locator(`[data-type="${t.key}"]`)).toHaveText(t.label)
    await expect(types.locator('[data-type="meeting"]')).toHaveAttribute("href", new RegExp(`${MEETING_SCREEN}$`))
    // 기본은 지식 카드 — 칸 정의가 열로 선다
    await expect(types.locator('[data-type="card"]')).toHaveAttribute("aria-current", "page")
    await expect(page.getByTestId("object-table")).toBeVisible()
  })

  test("연혁 — 칸이 모두 열로 서고, 선택지로 거르고, 머리로 정렬하고, 상세에 모든 칸이 보인다", async ({ page }) => {
    const record = OBJECT_TYPES.find((t) => t.key === "record")!
    await page.goto("/omnis?type=record&f:title:contains=" + MARK)
    const table = page.getByTestId("object-table")
    const heads = table.locator("thead th")
    await expect(heads).toHaveCount(record.fields.length)
    for (const f of record.fields) await expect(heads.filter({ hasText: f.label }).first()).toBeVisible()
    await expect(table.locator("tbody tr[data-row-id]")).toHaveCount(2)

    // 선택지 거르기(수상) — 폼으로 보낸다
    const form = page.getByRole("form", { name: "거르기" })
    await form.getByRole("combobox", { name: /^종류/ }).selectOption({ label: "수상" })
    await form.getByRole("button", { name: "거르기" }).click()
    await expect(page).toHaveURL(/f%3Akind%3Aeq=award|f:kind:eq=award/)
    await expect(table.locator("tbody tr[data-row-id]")).toHaveCount(1)
    await expect(table.locator("tbody")).toContainText(`${MARK} 수상`)
    await expect(table.locator("tbody")).toContainText("수상")

    // 상세 — 모든 칸 · 값 이력 · 근거 자리
    await table.getByRole("link", { name: `${MARK} 수상` }).click()
    await expect(page).toHaveURL(/\/omnis\/types\/record\//)
    const fields = page.getByRole("region", { name: "칸" })
    for (const f of record.fields) await expect(fields.locator(`[data-field="${f.key}"]`)).toBeVisible()
    await expect(fields.locator('[data-field="organizer"]')).toContainText("주최 기관")
    await expect(page.getByRole("region", { name: "값 이력" })).toBeVisible()
    await expect(page.getByRole("region", { name: "근거" })).toBeVisible()
    await expect(page.getByRole("link", { name: "맞춤 화면" })).toHaveAttribute("href", /\/omnis\/records$/)
  })

  test("정렬 머리 · 없는 유형 · 볼 수 없는 대상", async ({ page }) => {
    await page.goto("/omnis?type=record&f:title:contains=" + MARK)
    const table = page.getByTestId("object-table")
    // 기본은 시작일 내림차순(수상 11/3 → 포럼 10/1). 머리를 누르면 오름차순, 한 번 더 누르면 내림차순
    await expect(table.locator("tbody tr[data-row-id]").first()).toContainText(`${MARK} 수상`)
    await table.locator("thead").getByRole("link", { name: /^시작일/ }).click()
    await expect(page).toHaveURL(/sort=starts_on/)
    await expect(table.locator("tbody tr[data-row-id]").first()).toContainText(`${MARK} 포럼`)
    await table.locator("thead").getByRole("link", { name: /^시작일/ }).click()
    await expect(page).toHaveURL(/sort=-starts_on/)
    await expect(table.locator("tbody tr[data-row-id]").first()).toContainText(`${MARK} 수상`)

    await page.goto("/omnis?type=no_such_type")
    await expect(page.getByText("그 유형이 없습니다.")).toBeVisible()
    // /omnis 의 loading.tsx 로 응답이 먼저 흘러 나가 상태는 200 — 화면이 404 를 그린다(못 보는 것과 없는 것은 같은 답)
    await page.goto("/omnis/types/record/no-such-id")
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible()
  })
})
