/**
 * 폰(390px) 채팅 — 긴 글 · 답장 인용 · 긴 URL · 표 · 코드가 화면 밖으로 나가지 않는다.
 * 2026-12-09 기능 요청: 긴 글에 답장한 내 말풍선이 화면보다 넓어져 왼쪽 본문이 잘렸다(IMG_7366). 인용 줄(한 줄 말줄임)의 폭이 말풍선을 밀었다.
 * 지키는 것: 사람 방의 말풍선은 모두 화면 안(0 ~ 390px)에 들고, 옴니스 답의 표 · 코드는 상자 안에서 가로로 밀린다(상자는 화면 안).
 * 시험 DB 에 방을 직접 넣는다 — 로컬 DB(CI · e2e-local)에서만. 스크린샷은 test-results(실패 때 보려고)와 E2E_SHOTS 폴더(지정했을 때).
 */
import { randomUUID } from "node:crypto"
import { expect, test, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 고친다")
test.describe.configure({ mode: "serial" })

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const GROUP = `bubble-${randomUUID()}`
const OMNIS = `bubble-omnis-${randomUUID()}`
let queryId: string | null = null

const LONG = '제가 채팅창에 강의 내용들을 다 치고 한번에 워드로 빼보려고 시도했는데, "현재 제게 전달된 대화에는 첫 번째 강의와 두 번째 강의 앞부분의 원문이 보이지 않습니다." 이렇게 뜨네요..'
const LONG_URL = "https://example.com/very/long/path/to/the/regulatory/document/2026/12/09/attachments/file-name-without-any-break-points-at-all.pdf?download=1&token=abcdefghijklmnopqrstuvwxyz0123456789"
const NO_SPACE = "가".repeat(30) + "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".repeat(2)
const ANSWER = [
  "정리한 표와 코드입니다.",
  "",
  "| 사업명 | 주관 기관 | 담당 | 현재 단계 | 마감 | 남은 서류 | 메모 |",
  "|---|---|---|---|---|---|---|",
  "| 바이오 소재 실증연구 지원사업 | 한국산업기술진흥원 | 사원1 | 서류 보완 요청 대응 | 11월 14일 | 가산점 증빙, 재무제표 3개년 | 보완 요청 메일 확인이 필요합니다 |",
  "",
  "```ts",
  "const veryLongVariableNameForTesting = await someService.fetchEverythingWithAVeryLongMethodName({ includeArchived: true, pageSize: 100 })",
  "```",
  "",
  `원문: ${LONG_URL}`,
  "",
  NO_SPACE,
].join("\n")

test.beforeAll(async () => {
  const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
  const other = await prisma.user.findFirstOrThrow({ where: { name: "부팀장" } })
  const system = await prisma.user.upsert({
    where: { id: "system" },
    update: {},
    create: { id: "system", name: "Omnis", passwordHash: "!", role: "MEMBER", isActive: false, position: "시스템" },
  })
  const t0 = Date.now() - 10 * 60_000
  const at = (i: number) => new Date(t0 + i * 30_000)

  await prisma.chatRoom.create({
    data: { id: GROUP, name: "시험 — 긴 말풍선", kind: "GROUP", createdById: me.id, lastMessageAt: new Date(), members: { create: [{ userId: me.id }, { userId: other.id }] } },
  })
  const long = await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: other.id, content: LONG, createdAt: at(0) } })
  await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: me.id, content: "기억해서 한꺼번에 정리할 수 있습니다", replyToId: long.id, createdAt: at(1) } })
  await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: other.id, content: "짧은 글에 긴 글 답장", createdAt: at(2) } })
  await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: other.id, content: `자료 링크 ${LONG_URL}`, createdAt: at(3) } })
  await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: me.id, content: LONG_URL, createdAt: at(4) } })
  await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: me.id, content: NO_SPACE, createdAt: at(5) } })
  await prisma.chatMessage.create({ data: { roomId: GROUP, authorId: other.id, content: "| 칸 | 칸 |\n|---|---|\n| " + NO_SPACE + " | 끝 |", createdAt: at(6) } })

  await prisma.chatRoom.create({ data: { id: OMNIS, name: "시험 — 넓은 답", kind: "OMNIS_DM", createdById: me.id, lastMessageAt: new Date(), members: { create: { userId: me.id } } } })
  const q = "표와 코드로 정리해 줘"
  await prisma.chatMessage.create({ data: { roomId: OMNIS, authorId: me.id, content: `${q} ${LONG_URL}`, createdAt: at(0) } })
  const query = await prisma.omnisQuery.create({ data: { userId: me.id, question: q, answer: ANSWER, sources: [] } })
  queryId = query.id
  await prisma.chatMessage.create({ data: { roomId: OMNIS, authorId: system.id, content: ANSWER, omnisQueryId: query.id, createdAt: at(1) } })
})

test.afterAll(async () => {
  await prisma?.chatMessage.deleteMany({ where: { roomId: { in: [GROUP, OMNIS] } } })
  if (queryId) await prisma?.omnisQuery.delete({ where: { id: queryId } }).catch(() => {})
  await prisma?.chatRoom.deleteMany({ where: { id: { in: [GROUP, OMNIS] } } })
  await prisma?.$disconnect()
})

/** 보이는 요소 가운데 화면(0 ~ 너비) 밖으로 나간 것 — 설명 문자열 목록 */
async function outside(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const w = document.documentElement.clientWidth
    return [...document.querySelectorAll<HTMLElement>(sel)]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.left < -0.5 || r.right > w + 0.5))
      .map(({ el, r }) => `${el.tagName.toLowerCase()}[${Math.round(r.left)}..${Math.round(r.right)}] ${el.textContent?.slice(0, 30)}`)
  }, selector)
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` })
}

test.describe("폰 채팅 — 긴 글이 화면 안에", { tag: "@mobile" }, () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "팀장")
  })

  test("사람 방 — 답장 인용 · 긴 URL · 띄어쓰기 없는 글 · 표 모양 글의 말풍선이 화면 안", async ({ page }) => {
    await page.goto(`/chat/${GROUP}`)
    const reply = page.locator("[data-bubble]", { hasText: "기억해서 한꺼번에 정리할 수 있습니다" })
    await expect(reply).toBeVisible({ timeout: 60_000 })
    await expect(page.locator("[data-bubble]", { hasText: "끝" })).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await shot(page, "mobile-bubble-people-390")

    expect(await outside(page, "[data-bubble], [data-reply-in-bubble], [data-bubble] a"), "말풍선이 화면 밖으로 나가면 안 된다").toEqual([])
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, "페이지가 가로로 밀리면 안 된다").toBeLessThanOrEqual(0)
    // 인용 줄은 말풍선 폭 안에서 말줄임 — 말풍선은 화면 폭의 85%를 넘지 않는다
    const box = (await reply.boundingBox())!
    expect(box.width).toBeLessThanOrEqual(390 * 0.85)
    await reply.scrollIntoViewIfNeeded()
    await shot(page, "mobile-bubble-reply-390")
  })

  test("옴니스 답 — 표 · 코드는 상자 안에서 가로로 밀리고, 상자 · 긴 URL 은 화면 안", async ({ page }) => {
    await page.goto(`/chat/${OMNIS}`)
    const answer = page.locator("[data-omnis-message]", { hasText: "정리한 표와 코드입니다" }).first()
    await expect(answer).toBeVisible({ timeout: 60_000 })
    await answer.locator("pre").first().scrollIntoViewIfNeeded()
    await page.evaluate(() => document.fonts.ready)
    await shot(page, "mobile-bubble-omnis-390")

    expect(await outside(page, "[data-omnis-message], [data-omnis-message] pre, [data-copyable-sheet], [data-omnis-message] table:not([data-copyable-sheet] table), [data-bubble]"), "답 상자가 화면 밖으로 나가면 안 된다").toEqual([])
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow, "페이지가 가로로 밀리면 안 된다").toBeLessThanOrEqual(0)
    // 코드는 줄을 바꾸지 않고 상자 안에서 민다
    const pre = answer.locator("pre").first()
    const scrolls = await pre.evaluate((el) => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX !== "visible" && getComputedStyle(el).overflowX !== "hidden")
    expect(scrolls, "긴 코드 줄은 pre 안에서 가로로 밀려야 한다").toBe(true)
  })
})
