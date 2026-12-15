/**
 * 업무 스레드 스크롤 — 열면 맨 아래, 내가 보낸 글은 따라 내려간다. 위로 올려 읽는 중에는 글 수가 바뀌어도 끌어내리지 않는다
 * (규칙은 전사방과 같은 lib/chat-follow.ts 의 followOnAppend — 판정 자체는 단위 시험이 지킨다).
 * 예전에는 글 수가 바뀌면 조건 없이 맨 아래로 내려갔다(task-sidebar.tsx).
 *
 *   pnpm run test:e2e:local -- tests/feature/task-thread-follow.spec.ts
 *
 * 스레드 글을 DB 에 직접 넣는다(재구성 AI 를 25번 부르지 않으려고) — 격리된 시험 DB(E2E_ISOLATED)에서만 돈다.
 */
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { quickLogin } from "./_setup"

const scroller = (page: Page) => page.locator('[role="log"][aria-label="업무 스레드"]').filter({ visible: true }).locator("..")
const gap = (page: Page) => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)

test.describe("격리된 시험 DB 에서만", () => {
  test.skip(process.env.E2E_ISOLATED !== "true", "스레드 글을 DB 에 직접 넣는다")

  const prisma = new PrismaClient()
  const stamp = Date.now()
  let taskId = ""

  test.beforeAll(async () => {
    const author = await prisma.user.findFirstOrThrow({ where: { name: "부팀장" }, select: { id: true } })
    const manager = await prisma.user.findFirstOrThrow({ where: { name: "팀장" }, select: { id: true } })
    taskId = (await prisma.task.create({ data: { name: `스레드스크롤 ${stamp}`, slug: `thread-follow-${stamp}`, instructorId: manager.id } })).id
    const at = Date.now() - 60 * 60_000
    await prisma.chatMessage.createMany({
      data: Array.from({ length: 25 }, (_, i) => ({
        roomId: "default-room",
        taskId,
        authorId: author.id,
        content: `채우기 ${i} ${"줄 ".repeat(30)}`,
        createdAt: new Date(at + i * 1000),
      })),
    })
  })

  test.afterAll(async () => {
    await prisma.task.updateMany({ where: { id: taskId }, data: { archived: true } })
    await prisma.$disconnect()
  })

  test("열면 맨 아래 · 위로 올리면 맨 아래로 단추 · 내가 보내면 맨 아래 · 사용법 문구가 없다", async ({ page }) => {
    await quickLogin(page, "팀장")
    await page.goto(`/chat/task/${taskId}`)
    await expect(page.getByText("채우기 24").first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => gap(page)).toBeLessThan(80)

    // 머리줄 · 빈 칸 · 입력창 아래에 사용법을 적지 않는다
    await expect(page.getByText("글을 남기면 옴니스가 업무 카드를 갱신합니다")).toHaveCount(0)
    await expect(page.getByText(/Enter 보내기/)).toHaveCount(0)

    await scroller(page).hover()
    await page.mouse.wheel(0, -2500)
    await expect.poll(() => gap(page)).toBeGreaterThan(200)
    // 떨어지면 맨 아래로 단추가 뜬다 — 붙은 글이 없으니 배지(새 메시지 N개)는 없다
    const toBottom = page.locator("[data-scroll-bottom]")
    await expect(toBottom).toBeVisible()
    await expect(toBottom).toHaveAccessibleName("맨 아래로")
    // 누르면 맨 아래로 가고 단추는 걷힌다
    await toBottom.click()
    await expect.poll(() => gap(page)).toBeLessThan(80)
    await expect(toBottom).toHaveCount(0)
    await scroller(page).hover()
    await page.mouse.wheel(0, -2500)
    await expect.poll(() => gap(page)).toBeGreaterThan(200)

    const mine = `내가 보낸 글 ${stamp}`
    const box = page.locator("[data-composer-pill] textarea").first()
    await expect.poll(() => box.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))), { timeout: 30_000 }).toBe(true)
    await box.fill(mine)
    await box.press("Enter")
    await expect(page.getByText(mine).first()).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => gap(page)).toBeLessThan(80)
  })
})
