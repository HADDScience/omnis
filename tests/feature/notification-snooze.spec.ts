/**
 * 벨의 완료 확인 — 「아직이요」로 미루면 재촉이 멈추고, 시각이 지나면 다시 재촉한다. 끝난 업무에는 수락이 남지 않는다.
 *
 *   pnpm run test:e2e:local tests/feature/notification-snooze.spec.ts
 */
import { expect, test } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

// CI 도 로컬 시험 DB 다 — 원격 DB 에서만 건너뛴다
const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")

test.describe("알림 미루기 @nav @tasks", () => {
  test.skip(!LOCAL_DB, "알림을 DB 에 직접 넣는다")
  const prisma = new PrismaClient()
  const name = `알림 미루기 확인용 ${Date.now()}`
  let taskId = ""
  let userId = ""

  test.beforeAll(async () => {
    const me = await prisma.user.findFirstOrThrow({ where: { name: "사원1" }, select: { id: true } })
    userId = me.id
    const t = await prisma.task.create({
      data: { name, slug: `snooze-${Date.now()}`, instructorId: me.id, status: "IN_PROGRESS", assignees: { create: [{ userId: me.id }] } },
    })
    taskId = t.id
    await prisma.notification.create({
      data: { userId, type: "task_done_confirm", title: `완료 확인: ${name}`, content: "완료로 표시할까요?", entityId: taskId, actionType: "confirm_done", createdAt: new Date(Date.now() - 86_400_000) },
    })
    await prisma.notification.create({
      data: { userId, type: "task_assigned", title: `새 업무: ${name}`, content: "수락", entityId: taskId, actionType: "accept_task" },
    })
    // 미룬 줄이 이 아래로 내려가야 한다
    await prisma.notification.create({ data: { userId, type: "info", title: `그 뒤 알림 ${name}` } })
  })

  test.afterAll(async () => {
    await prisma.notification.deleteMany({ where: { userId, title: { contains: name } } })
    await prisma.task.delete({ where: { id: taskId } }).catch(() => {})
    await prisma.$disconnect()
  })

  // 지키는 것: 「아직이요」를 누르면 그 알림은 재촉을 멈추고 맨 위에서 내려가되, 없어지지 않고 때가 되면 다시 묻는다
  test("아직이요 → 맨 위에서 내려감 → 시각이 지나면 다시 위로 · 완료하면 수락도 닫힘", async ({ page }) => {
    await login(page, "사원1")
    const before = (await (await page.request.get("/api/notifications")).json()) as { title: string }[]
    const at = (list: { title: string }[], t: string) => list.findIndex((n) => n.title === t)
    expect(at(before, `완료 확인: ${name}`)).toBeLessThan(at(before, `그 뒤 알림 ${name}`))

    await page.getByRole("button", { name: "알림", exact: true }).first().click()
    const row = page.locator("div.px-3", { hasText: `완료 확인: ${name}` }).filter({ has: page.getByRole("button") }).last()
    await row.getByRole("button", { name: "아직이요" }).click()
    await expect(row.getByRole("button", { name: "아직이요" })).toHaveCount(0)
    await expect(row).toBeVisible()
    await expect(row.getByRole("button", { name: "알림 삭제" })).toHaveCount(0)
    const below = page.getByText(`그 뒤 알림 ${name}`)
    expect((await row.boundingBox())!.y).toBeGreaterThan((await below.boundingBox())!.y)

    const n = await prisma.notification.findFirstOrThrow({ where: { userId, entityId: taskId, actionType: "confirm_done" } })
    expect(n.resolvedAt).toBeNull()
    expect(n.snoozedUntil!.getTime()).toBeGreaterThan(Date.now())
    const home = (await (await page.request.get("/api/home/suggestions")).json()) as { items: { key: string }[] }
    expect(home.items.map((i) => i.key)).not.toContain(`approval:${n.id}`)
    // 전체 삭제로도 없어지지 않는다
    expect((await page.request.delete(`/api/notifications?id=${n.id}`)).status()).toBe(409)

    // 시각이 지나면 다시 응답 대기
    await prisma.notification.update({ where: { id: n.id }, data: { snoozedUntil: new Date(Date.now() - 1000) } })
    const after = (await (await page.request.get("/api/notifications")).json()) as { title: string }[]
    expect(at(after, `완료 확인: ${name}`)).toBeLessThan(at(after, `그 뒤 알림 ${name}`))

    // 완료하면 남은 수락도 닫힌다
    expect((await page.request.patch(`/api/notifications`, { data: { id: n.id, response: "confirm_done" } })).ok()).toBe(true)
    await expect.poll(() => prisma.notification.count({ where: { entityId: taskId, actionType: { not: null }, resolvedAt: null } })).toBe(0)
  })
})
