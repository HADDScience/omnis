/**
 * 업무 완료 시각 — 완료로 바꾸면 상세 · 목록 · 보드에 「완료 M/D HH:MM」, 완료를 풀면 사라진다(2026-12-15).
 *
 *   pnpm run test:e2e:local tests/feature/task-completed-at.spec.ts
 */
import { expect, test } from "@playwright/test"
import { login } from "./_setup"
import { gotoTab, switchTasksView } from "./_actions"

const STAMP = /^완료 \d{1,2}\/\d{1,2} \d{2}:\d{2}$/

// 지키는 것: 완료로 바꾼 때가 업무 상세 · 목록 · 보드에 보이고, 완료를 풀면 지워진다. MCP 와 같은 값(API)이 남는다
test("완료 시각 — 상세에서 완료로 바꾸면 보이고, 목록 · 보드에도 보이며, 풀면 사라진다", { tag: "@tasks" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, "팀장")
  const name = `완료 시각 시험 ${Date.now()}`
  const res = await page.request.post("/api/tasks", { data: { name, ownerNames: ["팀장"] } })
  expect(res.status()).toBe(201)
  const { id } = (await res.json()) as { id: string }

  await page.goto(`/tasks/${id}`)
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("[data-completed-at]")).toHaveCount(0)

  const patch = (status: string) => page.request.patch(`/api/tasks/${id}`, { data: { status } })
  expect((await patch("DONE")).status()).toBe(200)
  const saved = (await (await page.request.get(`/api/tasks/${id}`)).json()) as { completedAt: string | null }
  expect(saved.completedAt).toBeTruthy()
  // 다시 완료로 저장해도 처음 완료한 시각을 지킨다
  expect((await patch("DONE")).status()).toBe(200)
  expect(((await (await page.request.get(`/api/tasks/${id}`)).json()) as { completedAt: string }).completedAt).toBe(saved.completedAt)

  await page.reload()
  await expect(page.locator("[data-completed-at]").first()).toHaveText(STAMP)

  // 목록 · 보드 — 팀장이 담당이라 기본 범위(내 업무)에 있다
  await gotoTab(page, "업무")
  await switchTasksView(page, "목록")
  const row = page.locator(`[data-task-row="${id}"], a[href$="/tasks/${id}"]`).first()
  await expect(row.locator("[data-completed-at]")).toHaveText(STAMP, { timeout: 30_000 })
  await switchTasksView(page, "보드")
  const card = page.locator(`a[href$="/tasks/${id}"]`).filter({ visible: true }).first().locator("xpath=ancestor::div[contains(@class,'cursor-grab')][1]")
  await expect(card.locator("[data-completed-at]")).toHaveText(STAMP)

  // 완료를 풀면 비운다
  expect((await patch("IN_PROGRESS")).status()).toBe(200)
  expect(((await (await page.request.get(`/api/tasks/${id}`)).json()) as { completedAt: string | null }).completedAt).toBeNull()
  await page.goto(`/tasks/${id}`)
  await expect(page.getByText(name).first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("[data-completed-at]")).toHaveCount(0)

  await page.request.delete(`/api/tasks/${id}`)
})
