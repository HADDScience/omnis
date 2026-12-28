/**
 * 첨부 카드가 든 내 글이 좁은 채팅 칸 밖으로 나가지 않는다 — PC 오른쪽 사이드 패널(약 400px) · 전체 화면 채팅 · 폰.
 * 2026-12-28 제보: 사이드 패널에서 1:1 방을 열면 여러 줄 글 + 파일 3개를 보낸 내 말풍선이 패널 왼쪽 밖으로 잘렸다
 * (글 첫 글자가 잘리고, 카드 옆 공유 단추가 반쯤 잘리고, 목록에 가로 스크롤이 생겼다).
 * 까닭: 파일 카드(340px) + 공유 단추가 말풍선 줄의 최소 폭이 되어 줄이 글 칸(85%)보다 넓어졌고, 오른쪽 정렬이라 왼쪽으로 넘쳤다.
 * 시험 DB 에 방을 직접 넣는다 — 로컬 DB(CI · e2e-local)에서만.
 */
import { randomUUID } from "node:crypto"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { login } from "./_setup"

const LOCAL_DB = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "")
test.skip(!LOCAL_DB, "시험 DB 를 직접 고친다")
test.describe.configure({ mode: "serial" })

const prisma = LOCAL_DB ? new PrismaClient() : (null as unknown as PrismaClient)
const ROOM = `side-bubble-${randomUUID()}`
let meId = ""

// MCP post_message 로 보낸 글과 같은 꼴 — 줄바꿈 · 「- 」 목록 · 빈 줄
const BODY = [
  "말씀하신 서류 보내드립니다. 산재보험으로 처리할지 4대보험으로 처리할지 먼저 정해야 할 것 같다고 하셔서, 지금까지 모인 것만 우선 보내드립니다.",
  "",
  "- 현장실습 협약서 스캔본 (첨부)",
  "- 사원 주민등록등본 (첨부)",
  "- 사원 인적사항",
  "  주소: 예시시 예시구 예시대로 123 101동 1008호",
  "",
  "자세한 내용은 통화로 말씀 나누셔도 된다고 하셨습니다. 감사합니다!",
].join("\n")
const FILES = [
  { name: "현장실습_협약서_스캔_261228.pdf", size: 2_500_000 },
  { name: "사원_주민등록등본.pdf", size: 1_500_000 },
  { name: "예시회사_창업성장기술개발사업(디딤돌)_기술개발계획서_최종본.pdf", size: 3_200_000 },
]

test.beforeAll(async () => {
  const me = await prisma.user.findFirstOrThrow({ where: { name: "팀장" } })
  const other = await prisma.user.findFirstOrThrow({ where: { name: "부팀장" } })
  meId = me.id
  await prisma.chatRoom.create({
    data: { id: ROOM, name: "시험 — 첨부 말풍선", kind: "GROUP", createdById: me.id, lastMessageAt: new Date(), members: { create: [{ userId: me.id }, { userId: other.id }] } },
  })
  const t0 = Date.now() - 5 * 60_000
  await prisma.chatMessage.create({ data: { roomId: ROOM, authorId: other.id, content: "서류 준비되면 보내 주세요", createdAt: new Date(t0) } })
  const msg = await prisma.chatMessage.create({ data: { roomId: ROOM, authorId: me.id, content: BODY, createdAt: new Date(t0 + 60_000) } })
  for (const f of FILES) {
    const id = randomUUID()
    await prisma.file.create({ data: { id, name: f.name, path: `/api/files/${id}/raw`, size: f.size, mimeType: "application/pdf", messageId: msg.id, privateToUserId: me.id } })
  }
})

test.afterAll(async () => {
  await prisma?.file.deleteMany({ where: { message: { roomId: ROOM } } })
  await prisma?.chatMessage.deleteMany({ where: { roomId: ROOM } })
  await prisma?.chatRoom.deleteMany({ where: { id: ROOM } })
  await prisma?.$disconnect()
})

/** 칸(container) 밖으로 나간 말풍선 · 첨부 카드 · 공유 단추 — 설명 문자열 목록 */
async function outside(container: Locator): Promise<string[]> {
  return container.evaluate((root) => {
    const box = root.getBoundingClientRect()
    return [...root.querySelectorAll<HTMLElement>("[data-message-body], [data-bubble], [data-attachment-file], [data-attachment-file-row] button")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5))
      .map(({ el, r }) => `${el.tagName.toLowerCase()}[${Math.round(r.left)}..${Math.round(r.right)} / ${Math.round(box.left)}..${Math.round(box.right)}] ${el.textContent?.slice(0, 24)}`)
  })
}

/** 메시지 목록이 가로로 밀리는가 */
async function scrollsSideways(list: Locator) {
  return list.evaluate((el) => el.scrollWidth - el.clientWidth)
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` })
}

async function expectInside(page: Page, scope: Locator, name: string) {
  const bubble = scope.locator("[data-bubble]", { hasText: "감사합니다" })
  await expect(bubble).toBeVisible({ timeout: 60_000 })
  await expect(scope.locator("[data-attachment-file]")).toHaveCount(FILES.length)
  await page.evaluate(() => document.fonts.ready)
  await scope.locator("[data-attachment-file]").last().scrollIntoViewIfNeeded()
  await shot(page, name)
  expect(await outside(scope), "말풍선 · 첨부 카드가 칸 밖으로 나가면 안 된다").toEqual([])
  const list = scope.locator("[data-keep-bottom]").first()
  expect(await scrollsSideways(list), "메시지 목록에 가로 스크롤이 생기면 안 된다").toBeLessThanOrEqual(0)
}

test.describe("PC — 첨부가 든 내 글", { tag: "@chat" }, () => {
  test.beforeEach(async ({ page }) => {
    await login(page, "팀장")
  })

  test("업무 보드 오른쪽 사이드 패널에서 말풍선 · 카드가 패널 안", async ({ page }) => {
    await page.evaluate(
      ({ uid, room }) => {
        localStorage.setItem(`omnis.panel.room.${uid}`, JSON.stringify({ id: room, key: `room:${room}`, kind: "GROUP", name: "시험 — 첨부 말풍선" }))
        localStorage.setItem("omnis:right-panel-open", "1")
      },
      { uid: meId, room: ROOM },
    )
    await page.goto("/tasks")
    const panel = page.locator("[data-panel-messenger]")
    await expect(panel).toBeVisible({ timeout: 60_000 })
    await expectInside(page, panel, "side-panel-bubble-1440")
  })

  test("전체 화면 채팅에서도 말풍선 · 카드가 칸 안", async ({ page }) => {
    await page.goto(`/chat/${ROOM}`)
    await expectInside(page, page.locator("[data-chat-room-chrome]").first(), "chat-bubble-files-1440")
  })
})

test.describe("폰 — 첨부가 든 내 글", { tag: ["@chat", "@mobile"] }, () => {
  test("말풍선 · 카드가 화면 안", async ({ page }) => {
    await login(page, "팀장")
    await page.goto(`/chat/${ROOM}`)
    await expectInside(page, page.locator("[data-chat-room-chrome]").first(), "mobile-bubble-files-390")
  })
})
