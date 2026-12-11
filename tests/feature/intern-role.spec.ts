/**
 * 인턴 역할(2026-12-10 결정) — 업무 위계 P → A → B → D(인턴 담당) → E, 그리고 A 아래 옆 업무 X.
 * 인턴은 D 와 그 아래만 본다. 위(A · B) · 옆(X) · 프로젝트 이름 · 전사방 바닥 글은 이름까지 안 보인다.
 * grant · 기간은 CLI 가 DB 에 쓰는 값이라 여기서는 DB 에 직접 써서 바로 먹는지 본다.
 * 설계: omnis-reports/intern-role-design-261209.md
 */
import { createHash, randomBytes } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { hashSync } from "bcryptjs"
import { PrismaClient } from "../../generated/prisma/client"
import { ONBOARDING_VERSION } from "../../lib/onboarding-version"
import { DEMO_PASSWORD, hideSurveyBanner } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.use({ viewport: { width: 1280, height: 860 } })
test.describe.configure({ mode: "serial" })
// 첫 시험은 닫힌 화면 다섯 · 업무 화면 둘 · API 여럿을 한 번에 돈다
test.setTimeout(180_000)

const prisma = new PrismaClient()
const tag = `인턴시험${Date.now().toString(36)}`
const INTERN = `${tag}인턴`
const ids: Record<string, string> = {}

async function task(key: string, name: string, opts: { parent?: string; assignee?: string; instructor: string; project?: string }) {
  const t = await prisma.task.create({
    data: {
      name,
      slug: `${tag}-${key}`.toLowerCase(),
      instructorId: opts.instructor,
      parentTaskId: opts.parent ?? null,
      projectId: opts.project ?? null,
      ...(opts.assignee ? { assignees: { create: [{ userId: opts.assignee }] } } : {}),
    },
  })
  ids[key] = t.id
  return t
}

async function loginAs(page: Page, name: string) {
  await hideSurveyBanner(page)
  await page.addInitScript(() => {
    localStorage.setItem("omnis:nudge-off:install", "1")
    localStorage.setItem("omnis:nudge-off:push", "1")
  })
  await page.goto("/login")
  await page.getByRole("textbox", { name: "이름" }).fill(name)
  await page.getByRole("textbox", { name: "비밀번호" }).fill(DEMO_PASSWORD)
  await page.getByRole("button", { name: "로그인", exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 20_000 })
}

test.beforeAll(async () => {
  if (!LOCAL_DB) return
  const lead = await prisma.user.findFirstOrThrow({ where: { name: "팀장" }, select: { id: true } })
  const intern = await prisma.user.create({
    data: { name: INTERN, role: "INTERN", position: "인턴", passwordHash: hashSync(DEMO_PASSWORD, 10) },
  })
  ids.intern = intern.id
  const project = await prisma.project.create({ data: { name: `${tag} 비밀 프로젝트` } })
  await task("a", `${tag} 상위A`, { instructor: lead.id, project: project.id })
  await task("b", `${tag} 상위B`, { instructor: lead.id, project: project.id, parent: ids.a })
  await task("d", `${tag} 맡은D`, { instructor: lead.id, project: project.id, parent: ids.b, assignee: intern.id })
  await task("e", `${tag} 하위E`, { instructor: lead.id, project: project.id, parent: ids.d })
  await task("x", `${tag} 옆X`, { instructor: lead.id, project: project.id, parent: ids.a })
  await prisma.chatMessage.create({ data: { roomId: "default-room", authorId: lead.id, taskId: ids.d, content: `${tag} D 첫 글` } })
  await prisma.chatMessage.create({ data: { roomId: "default-room", authorId: lead.id, taskId: ids.x, content: `${tag} X 비밀 글` } })
  await prisma.chatMessage.create({ data: { roomId: "default-room", authorId: lead.id, content: `${tag} 전사방 바닥 글` } })
})

test.afterAll(async () => {
  await prisma.$disconnect()
})

test("인턴은 맡은 업무와 그 아래만 보고, 위 · 옆 · 프로젝트는 이름도 보지 못한다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  await loginAs(page, INTERN)

  // 닫힌 화면은 채팅으로
  for (const closed of ["/calendar", "/crm", "/ip", "/omnis", "/settings/ai-budget"]) {
    await page.goto(closed)
    await page.waitForURL("**/chat", { timeout: 15_000 })
  }

  // 업무 목록 — D · E 만
  const list = await page.request.get("/api/tasks")
  expect(list.status()).toBe(200)
  const rows = (await list.json()) as { id: string; name: string; project?: unknown }[]
  const mine = rows.map((r) => r.id).sort()
  expect(mine).toEqual([ids.d, ids.e].sort())
  expect(JSON.stringify(rows)).not.toContain("비밀 프로젝트")

  // 위 · 옆 업무는 없는 업무와 같다
  for (const k of ["a", "b", "x"]) expect((await page.request.get(`/api/tasks/${ids[k]}`)).status(), k).toBe(404)
  const d = await page.request.get(`/api/tasks/${ids.d}`)
  expect(d.status()).toBe(200)
  const dText = await d.text()
  for (const hidden of ["상위A", "상위B", "옆X", "비밀 프로젝트"]) expect(dText).not.toContain(hidden)

  // 업무 화면 — D 스레드 첫 글이 보이고, 빵부스러기는 D 에서 시작
  await page.goto(`/tasks/${ids.d}`)
  await expect(page.getByText(`${tag} D 첫 글`).first()).toBeVisible({ timeout: 20_000 })
  const body = await page.locator("body").innerText()
  for (const hidden of ["상위A", "상위B", "옆X", "비밀 프로젝트"]) expect(body).not.toContain(hidden)
  await page.goto(`/tasks/${ids.x}`)
  await expect(page.getByText(`${tag} X 비밀 글`)).toHaveCount(0)

  // 채팅 — 전사방 바닥은 닫히고, D 스레드는 열린다
  expect([403, 404]).toContain((await page.request.get("/api/chat/messages?roomId=default-room")).status())
  const thread = await page.request.get(`/api/chat/messages?roomId=default-room&taskId=${ids.d}`)
  expect(thread.status()).toBe(200)
  expect(await thread.text()).toContain(`${tag} D 첫 글`)
  expect([403, 404]).toContain((await page.request.get(`/api/chat/messages?roomId=default-room&taskId=${ids.x}`)).status())
  // 범위 밖 업무로 글을 쓸 수 없다
  const post = await page.request.post("/api/chat/messages", { data: { roomId: "default-room", taskId: ids.x, content: "새 글" } })
  expect(post.status()).toBe(404)

  // 닫힌 API · 구성원 명단(역할 없이 이름 · 직급 · 부서)
  for (const closed of ["/api/crm/orgs", "/api/projects", "/api/calendar", "/api/activity"]) expect((await page.request.get(closed)).status(), closed).toBe(401)
  const people = (await (await page.request.get("/api/users")).json()) as Record<string, unknown>[]
  expect(people.some((p) => p.name === "팀장")).toBe(true)
  expect(people.every((p) => !("role" in p))).toBe(true)
  // 연 카드가 없으면 지식 카드도 없다
  expect(await (await page.request.get("/api/omnis")).json()).toEqual([])
})

test("하위 업무를 만들면 바로 범위에 들고, 자기 하위 아래로는 옮기지 못한다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  await loginAs(page, INTERN)
  const made = await page.request.post("/api/tasks", { data: { name: `${tag} 내가만든F`, parentTaskId: ids.d, ownerIds: [ids.intern] } })
  expect(made.status(), await made.text()).toBeLessThan(300)
  const list = (await (await page.request.get("/api/tasks")).json()) as { name: string }[]
  expect(list.some((t) => t.name === `${tag} 내가만든F`)).toBe(true)
  // 범위 밖 상위 아래에는 만들 수 없다
  expect((await page.request.post("/api/tasks", { data: { name: "몰래", parentTaskId: ids.x, ownerIds: [ids.intern] } })).status()).toBe(400)
  // 고리 — D 를 자기 하위 E 아래로
  const cycle = await page.request.patch(`/api/tasks/${ids.d}`, { data: { parentTaskId: ids.e } })
  expect(cycle.status()).toBe(400)
})

test("업무 탭 — 직원과 같은 화면을 범위 안 업무로만 받고, 상위 없이 · 범위 밖 상위로는 만들지 못한다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  // 사용 안내가 화면을 덮으면 「새 업무」 를 누를 수 없다 — 안내는 다른 시험이 본다
  await prisma.user.update({ where: { id: ids.intern }, data: { onboardingCompletedAt: new Date(), onboardingVersion: ONBOARDING_VERSION } })
  await loginAs(page, INTERN)

  // 서버가 보내는 문서(HTML + RSC 데이터) 전체에 범위 밖 업무 id · 이름 · 프로젝트가 한 건도 없다
  const doc = await page.request.get("/tasks")
  expect(doc.status()).toBe(200)
  const raw = await doc.text()
  const leaked = ["a", "b", "x"].filter((k) => raw.includes(ids[k]))
  expect(leaked, leaked.map((k) => raw.slice(Math.max(0, raw.indexOf(ids[k]) - 300), raw.indexOf(ids[k]) + 100)).join("\n----\n")).toEqual([])
  for (const hidden of ["상위A", "상위B", "옆X", "비밀 프로젝트"]) expect(raw).not.toContain(hidden)
  expect(raw).toContain(ids.d)
  expect(raw).toContain(ids.e)
  // 화면을 그리는 동안 오간 응답에도 범위 밖 id 가 없다
  const bodies: string[] = []
  page.on("response", async (r) => {
    if (r.request().resourceType() === "fetch" || r.request().resourceType() === "document") bodies.push(await r.text().catch(() => ""))
  })

  // 직원과 같은 화면 — 현황 띠 · 필터 · 보드. 사람별 칩 · 회사 현황 「상세」 · 프로젝트 정리는 없다
  await page.goto("/tasks")
  const root = page.locator("[data-intern-tasks]")
  await expect(root.getByText(`${tag} 맡은D`).first()).toBeVisible({ timeout: 20_000 })
  await expect(root.getByRole("button", { name: "필터" })).toBeVisible()
  await expect(root.getByText("멈춤").first()).toBeVisible()
  await expect(root.getByRole("button", { name: "상세" })).toHaveCount(0)
  await expect(root.getByRole("link", { name: "프로젝트 정리" })).toHaveCount(0)
  await expect(root.locator('a[href*="assignee="]')).toHaveCount(0)
  // 위계 — 하위 E 카드에 상위 D 가 상세 빵부스러기와 같은 꼴로 보인다
  await expect(root.locator("[data-task-path]", { hasText: `${tag} 맡은D` }).first()).toBeVisible()
  expect(bodies.filter((b) => ["a", "b", "x"].some((k) => b.includes(ids[k])))).toEqual([])

  // 만들기 — 서버가 상위 없음 · 범위 밖 상위를 거절한다
  const noParent = await page.request.post("/api/tasks", { data: { name: "뿌리로", ownerIds: [ids.intern] } })
  expect(noParent.status()).toBe(400)
  expect(await noParent.text()).toContain("상위 업무를 골라야")
  expect((await page.request.post("/api/tasks", { data: { name: "몰래", parentTaskId: ids.a, ownerIds: [ids.intern] } })).status()).toBe(400)
  expect(await prisma.task.count({ where: { name: { in: ["뿌리로", "몰래"] }, instructorId: ids.intern } })).toBe(0)

  // 화면 「새 업무」 — 상위를 고르고 만들면 그 하위로 생긴다
  await root.getByRole("button", { name: "새 업무" }).click()
  const dialog = page.getByRole("dialog")
  await dialog.getByLabel("상위 업무").selectOption(ids.e)
  await dialog.getByLabel("업무 이름").fill(`${tag} 화면에서G`)
  await dialog.getByRole("button", { name: "만들기" }).click()
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  await expect.poll(async () => (await prisma.task.findFirst({ where: { name: `${tag} 화면에서G` }, select: { parentTaskId: true } }))?.parentTaskId, { timeout: 10_000 }).toBe(ids.e)
  await expect(root.getByText(`${tag} 화면에서G`).first()).toBeVisible({ timeout: 15_000 })
})

test("grant 를 주고 거두면 다음 요청부터 바로 바뀌고, 기간이 끝나면 끊긴다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  await loginAs(page, INTERN)
  expect((await page.request.get(`/api/tasks/${ids.x}`)).status()).toBe(404)
  const grant = await prisma.internGrant.create({ data: { userId: ids.intern, kind: "task", target: ids.x, note: "e2e" } })
  expect((await page.request.get(`/api/tasks/${ids.x}`)).status()).toBe(200)
  await prisma.internGrant.update({ where: { id: grant.id }, data: { revokedAt: new Date() } })
  expect((await page.request.get(`/api/tasks/${ids.x}`)).status()).toBe(404)

  // 마지막 날이 지나면 — jwt 가 요청마다 다시 읽어 세션째 끊는다
  await prisma.user.update({ where: { id: ids.intern }, data: { accessUntil: new Date(Date.now() - 60_000) } })
  expect((await page.request.get("/api/tasks")).status()).toBe(401)
  // 기간이 끝난 인턴의 업무 탭 응답에도 회사 업무가 실리지 않는다(범위 밖 id 0건)
  const expired = await (await page.request.get("/tasks")).text()
  expect(["a", "b", "x", "d"].filter((k) => expired.includes(ids[k]))).toEqual([])
  await prisma.user.update({ where: { id: ids.intern }, data: { accessUntil: null } })
})

test("초대 링크로 비밀번호를 정하면 바로 채팅으로 들어가고, 링크는 한 번만 쓴다", async ({ page }) => {
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  const token = randomBytes(32).toString("base64url")
  const name = `${tag}초대`
  const user = await prisma.user.create({
    data: { name, role: "INTERN", isActive: false, passwordHash: hashSync(randomBytes(16).toString("hex"), 10) },
  })
  await prisma.inviteLink.create({
    data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86_400_000) },
  })
  await hideSurveyBanner(page)
  await page.goto(`/invite/${token}`)
  await expect(page.getByText(`${name} 님, 반갑습니다`)).toBeVisible({ timeout: 20_000 })
  await page.getByLabel("비밀번호", { exact: true }).fill("intern-pass-2026")
  await page.getByLabel("비밀번호 확인").fill("intern-pass-2026")
  await page.getByRole("button", { name: "시작하기" }).click()
  await page.waitForURL("**/chat", { timeout: 20_000 })
  expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).isActive).toBe(true)
  // 다시 열면 쓸 수 없는 링크
  expect((await page.request.get(`/api/invite/${token}`)).status()).toBe(404)
})

test("초대 가입 뒤 사용 안내를 끝까지 넘겨도 로그인 화면으로 가지 않는다 — 맡은 업무 0 · 방 0 인턴", async ({ page }) => {
  // 2026-12-10 운영: 안내가 인턴에게 닫힌 /calendar 로 옮겨 가자 서버가 로그인 안 된 사람으로 보고 /login 으로 보냈다
  test.skip(!LOCAL_DB, "시험 DB 를 직접 쓰고 읽는다")
  const token = randomBytes(32).toString("base64url")
  const name = `${tag}안내`
  const user = await prisma.user.create({
    data: { name, role: "INTERN", isActive: false, accessUntil: new Date(Date.now() + 7 * 86_400_000), passwordHash: hashSync(randomBytes(16).toString("hex"), 10) },
  })
  await prisma.inviteLink.create({
    data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86_400_000) },
  })
  // 맡은 업무 0 · 든 방 0 — 첫 화면이 빈 상태로 그려져야 한다
  expect(await prisma.taskAssignee.count({ where: { userId: user.id } })).toBe(0)
  await hideSurveyBanner(page)
  await page.goto(`/invite/${token}`)
  await expect(page.getByText(`${name} 님, 반갑습니다`)).toBeVisible({ timeout: 20_000 })
  await page.getByLabel("비밀번호", { exact: true }).fill("intern-pass-2026")
  await page.getByLabel("비밀번호 확인").fill("intern-pass-2026")
  await page.getByRole("button", { name: "시작하기" }).click()
  await page.waitForURL("**/chat", { timeout: 20_000 })

  // 사용 안내가 뜬다(처음 들어온 사람). 끝날 때까지 「다음」 을 누르며 한 번도 로그인 화면에 가지 않는지 본다
  const next = page.locator(".spotlight-next")
  await expect(next).toBeVisible({ timeout: 20_000 })
  const seen: string[] = []
  for (let i = 0; i < 12; i++) {
    const label = (await next.innerText()).trim()
    const stop = (await page.locator("[data-tour-stop]").getAttribute("data-tour-stop")) ?? ""
    seen.push(stop)
    expect(page.url()).not.toContain("/login")
    if (label === "안내 마치기") {
      // 마치면 서버에 남긴다 — 다음 접속에 다시 뜨지 않게
      const saved = page.waitForResponse((r) => r.url().includes("/api/onboarding") && r.request().method() === "POST")
      await next.click()
      expect((await saved).status()).toBe(200)
      break
    }
    await next.click()
    // 다음 장면이 그려질 때까지(장면을 옮기면 화면도 옮겨 간다)
    await expect(page.locator("[data-tour-stop]")).not.toHaveAttribute("data-tour-stop", stop, { timeout: 15_000 })
  }
  await expect(next).toBeHidden({ timeout: 10_000 })
  // 인턴에게 닫힌 화면으로 옮겨 가는 장면(캘린더 · 아카이브)은 없다
  expect(seen).not.toContain("calendar")
  expect(seen).not.toContain("archive")
  expect(seen).toContain("tasks")
  expect(page.url()).not.toContain("/login")
  await expect.poll(async () => (await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).onboardingCompletedAt, { timeout: 10_000 }).not.toBeNull()

  // 다시 열어도 채팅 — 안내는 다시 뜨지 않는다
  await page.reload()
  await page.waitForURL("**/chat", { timeout: 20_000 })
  await expect(next).toBeHidden()

  // 인턴에게 닫힌 화면을 주소로 열어도 로그인 화면이 아니라 채팅으로 간다
  for (const closed of ["/calendar", "/omnis"]) {
    await page.goto(closed)
    await page.waitForURL("**/chat", { timeout: 20_000 })
    expect(page.url()).not.toContain("/login")
  }
})
