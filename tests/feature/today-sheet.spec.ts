/**
 * 오늘 아침 시트 — 입구 카드 → 덱 두 개(오늘 할 일 · 대화 확인) → 대화 보기 → 답 → 다 끝나면 한 줄로 접힘. 계획: mydocs/plans/2026-12-16-today-sheet-ui.md
 * 계약: ~/work/omnis-reports/today-sheet/api.md. 시트 내용(GET /api/today-sheet)은 같은 타입의 고정 값으로 바꿔 끼운다 —
 * 백엔드가 고르는 결과와 상관없이 화면만 본다. 대화 보기(GET /api/today-sheet/conversation)와 답하기 · 고르기 POST 는 진짜 경로를 탄다.
 * 스위치(OMNIS_TODAY · today.users)는 가짜 Global Config 에 켜고 끝에서 지운다. 대상은 부팀장 한 명 — 다른 시험이 덜 쓰는 계정이라 겹침이 적다.
 * 폰은 같은 프로젝트 안에서 터치 문맥을 따로 연다 — 프로젝트가 갈리면 워커가 갈려 서로의 스위치 정리가 끼어든다.
 *
 *   pnpm run test:e2e:local tests/feature/today-sheet.spec.ts
 *   캡처: TODAY_SHEET_SHOTS=<폴더> 를 주면 단계마다 찍는다(데모 데이터)
 */
import { expect, test, type Browser, type Page } from "@playwright/test"
import { PrismaClient } from "../../generated/prisma/client"
import { hideSurveyBanner } from "./_setup"
import type { ReviewCandidate, TodayItem, TodaySheet } from "../../lib/today-sheet/types"

const prisma = new PrismaClient()
const ROOM = "default-room"
const USER = "부팀장" as const
const SHOTS = process.env.TODAY_SHEET_SHOTS

// 한 시험이 화면 열 개 남짓을 지난다 — 기본 60초로는 느린 기계에서 모자란다
test.describe.configure({ mode: "serial", timeout: 180_000 })

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function setFlags(page: Page, on: boolean) {
  const me = await prisma.user.findFirstOrThrow({ where: { name: USER }, select: { id: true } })
  const put = (data: unknown) => page.request.put("/api/admin/flags", { data })
  expect((await put({ kind: "flag", key: "OMNIS_TODAY", value: on ? "on" : null })).ok()).toBe(true)
  expect((await put({ kind: "people", key: "today.users", value: on ? { ids: [me.id], all: false } : null })).ok()).toBe(true)
}

/** 전사방에 글을 올리고 시트 고정 값을 만든다 — 대화 보기가 그 글로 내려간다 */
async function fixture(page: Page): Promise<{ sheet: TodaySheet; ids: string[] }> {
  const tag = Date.now().toString(36)
  const texts = [
    `금요일 미팅은 아주대 쪽으로 잡을까요 ${tag}`,
    `시료 보내는 건 다음 주로 미뤄도 될 것 같습니다 ${tag}`,
    `견적서 받으면 공유드릴게요 ${tag}`,
  ]
  const ids: string[] = []
  for (const content of texts) {
    const res = await page.request.post("/api/chat/messages", { data: { roomId: ROOM, content } })
    expect(res.ok()).toBe(true)
    ids.push(((await res.json()) as { id: string }).id)
  }
  const at = new Date().toISOString()
  const P = (name: string) => ({ id: `p-${name}`, name })
  const item = (id: string, kind: TodayItem["kind"], messageId: string, text: string, extra: Partial<TodayItem> = {}): TodayItem => ({
    id, kind, messageId, roomId: ROOM, author: P("팀장"), to: null, at, text, label: null, options: null, multi: null, note: null, ...extra,
  })
  const cands: ReviewCandidate[] = [
    { taskId: "t-a", title: "아주대 공동연구", assignees: ["부팀장"], lastAt: at, done: false },
    { taskId: "t-b", title: "시료 발송", assignees: ["사원1"], lastAt: at, done: false },
    { taskId: "t-c", title: "장비 견적", assignees: [], lastAt: null, done: true },
  ]
  const piece = (messageId: string, full: string, text: string) => ({
    messageId, author: P(USER), at, full, pieces: [{ key: `${messageId}#b0-${text.length}`, start: 0, end: text.length, text }],
  })
  const sheet: TodaySheet = {
    date: at.slice(0, 10),
    brief: [
      {
        id: "card-brief",
        taskId: "t-brief",
        title: "보니토 시제품 제작",
        roomId: ROOM,
        due: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        lastAt: at,
        assignees: ["부팀장", "사원1"],
        chip: "new_reply",
        items: [
          item("i-decide", "decide", ids[0], "시제품 색은 어느 쪽으로 할까요?", { label: "시제품 색", options: ["파랑", "초록"], multi: 1 }),
          item("i-answer", "answer", ids[1], "도면 최종본 받으셨나요?", { note: "12/15 사원1: 오늘 오후에 보내 드릴게요" }),
        ],
      },
    ],
    review: [
      {
        id: "rv-1",
        roomId: ROOM,
        roomName: "전사방",
        messages: [piece(ids[0], texts[0], "금요일 미팅은 아주대 쪽으로"), piece(ids[1], texts[1], "시료 보내는 건")],
        fact: null,
        candidates: cands,
        why: "question",
      },
      {
        id: "rv-2",
        roomId: ROOM,
        roomName: "전사방",
        messages: [piece(ids[2], texts[2], "견적서 받으면")],
        fact: { messageId: ids[1], author: P("사원1"), at, text: texts[1] },
        candidates: cands,
        why: "mention",
      },
    ],
    done: { brief: false, review: false },
  }
  return { sheet, ids }
}

/**
 * 시트와 쓰기를 계약(api.md) 모양으로 가로챈다 — 이 시험은 화면을 지킨다. 덱을 만들고 저장하는 쪽은 백엔드 시험(today-sheet-api.spec.ts)이 지킨다.
 * 대화 보기(/conversation)는 가로채지 않는다 — 진짜 방의 진짜 글로 내려가는지 본다
 */
async function mockSheet(page: Page, sheet: TodaySheet) {
  await page.route("**/api/today-sheet", (route) => (route.request().method() === "GET" ? route.fulfill({ json: sheet }) : route.continue()))
  const reply: Record<string, unknown> = {
    answer: { messageId: "m-sent", taskId: "t-a" },
    item: { ok: true },
    review: { ok: true, remaining: 0 },
    later: { ok: true },
  }
  await page.route(/\/api\/today-sheet\/(answer|item|review|later|done)$/, (route) => {
    const action = new URL(route.request().url()).pathname.split("/").pop()!
    if (route.request().method() !== "POST") return route.continue()
    if (action === "done") {
      const deck = (route.request().postDataJSON() as { deck: "brief" | "review" }).deck
      return route.fulfill({ json: { done: { brief: deck === "brief", review: deck === "review" } } })
    }
    return route.fulfill({ json: reply[action] })
  })
}

/** quickLogin 과 같다 — 다만 첫 화면을 60초까지 기다린다(이 시험은 서버가 막 떴을 때 첫 시험이 되기 쉽다) */
async function quickLogin(page: Page, name: typeof USER) {
  await hideSurveyBanner(page)
  await page.goto("/login")
  await page.getByRole("button", { name, exact: true }).click()
  await page.waitForURL("**/chat", { timeout: 60_000 })
}

async function phone(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
  return ctx.newPage()
}

// 서버가 막 떴을 때 첫 화면이 15초를 넘기기도 한다(로그인 대기 시간 초과) — 화면을 한 번 데워 둔다
test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000)
  for (const path of ["/login", "/chat"]) await request.get(path, { timeout: 90_000 }).catch(() => {})
})

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage()
  await quickLogin(page, USER)
  await setFlags(page, false)
  await page.close()
  await prisma.$disconnect()
})

// 지키는 것: 입구(목록 위 · 방의 「오늘」 아래) → 오늘 할 일에서 카드 안에서 답 → 이어서 대화 확인 → 대화 보기(진짜 글로 내려가 강조, PC 는 나란히)
//          → 「글마다 달라요」 로 갈라 글마다 고르기(pieceKeys) → 사실 한 줄 카드 → 다 끝나면 「오늘 아침 · 완료」 한 줄
test("PC — 입구 → 두 덱 → 대화 보기 → 답 → 완료로 접힘", { tag: "@chat" }, async ({ page }) => {
  await quickLogin(page, USER)
  await setFlags(page, true)
  const { sheet, ids } = await fixture(page)
  await mockSheet(page, sheet)
  const posts: { url: string; body: unknown }[] = []
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/today-sheet/")) posts.push({ url: r.url(), body: r.postDataJSON() })
  })

  await page.goto("/chat")
  const entry = page.locator('[data-today-entry="list"]')
  await expect(entry).toBeVisible({ timeout: 30_000 })
  await expect(entry.locator('[data-today-cell="brief"]')).toContainText("1")
  await expect(entry.locator('[data-today-cell="review"]')).toContainText("2")
  await shot(page, "pc-1-entry")

  // 방 대화의 「오늘」 아래에도 같은 입구
  await page.goto(`/chat/${ROOM}`)
  await expect(page.locator('[data-today-entry="room"]')).toBeVisible({ timeout: 30_000 })
  await shot(page, "pc-2-room-entry")

  await page.locator('[data-today-entry="room"] [data-today-cell="brief"]').click()
  const dlg = page.locator('[data-today-sheet="brief"]')
  await expect(dlg.locator('[data-today-card="task"]')).toContainText("보니토 시제품 제작")
  await expect(dlg.locator('[data-today-item="answer"]')).toContainText("오늘 오후에 보내 드릴게요")
  await shot(page, "pc-3-brief")
  await dlg.getByRole("button", { name: "초록" }).click()
  await dlg.getByRole("button", { name: "보내기" }).first().click()
  await expect(dlg.locator('[data-today-item="decide"] [data-today-sent]')).toContainText("초록으로 하겠습니다")
  await dlg.locator('[data-today-item="answer"]').getByRole("button", { name: "답하기" }).click()
  await dlg.getByRole("textbox").fill("네, 어제 받았습니다")
  await dlg.locator('[data-today-item="answer"]').getByRole("button", { name: "보내기" }).click()
  // 항목을 다 하면 마무리 장으로 넘어가고, 대화 확인을 이어서 할지 묻는다
  const cont = page.locator("[data-today-continue]")
  await expect(cont).toBeVisible()
  await expect(cont).toContainText("2")
  await shot(page, "pc-4-brief-fin")

  await cont.click()
  const rv = page.locator('[data-today-sheet="review"]')
  await expect(rv.locator('[data-today-card="review"]')).toContainText("이 2개 글은 어느 일 얘기인가요?")
  await rv.locator("[data-today-peek]").click()
  await expect(rv.locator(`[data-today-chat] [data-message-id="${ids[0]}"]`)).toBeVisible({ timeout: 15_000 })
  await expect(rv.locator('[data-today-layout="side"]')).toHaveAttribute("aria-pressed", "true")
  await expect(rv.locator('[data-today-card="review"]')).toBeVisible()
  await shot(page, "pc-5-peek-side")

  // 글마다 다르다 — 글 하나씩 고른다
  await rv.locator("[data-today-split]").click()
  await expect(rv.locator('[data-today-card="review"]')).toContainText("금요일 미팅은 아주대 쪽으로")
  await rv.locator("[data-today-cand]").filter({ hasText: "아주대 공동연구" }).click()
  await expect(rv.locator('[data-today-card="review"]')).toContainText("시료 보내는 건")
  await rv.getByRole("button", { name: "잘 모르겠어요" }).click()

  // 다음 장 — 사실 한 줄이 붙은 카드
  await expect(rv.locator("[data-today-fact]")).toContainText("시료 보내는 건")
  await shot(page, "pc-6-review-fact")
  await rv.getByRole("button", { name: "업무 아님" }).click()
  await expect(page.locator("[data-today-fin]")).toContainText("대화 확인은 여기까지예요")
  await page.locator("[data-today-close]").click()

  await expect(page.locator('[data-today-entry="done"]').first()).toContainText("오늘 아침 · 완료")
  await shot(page, "pc-7-done")

  const body = (end: string) => posts.filter((p) => p.url.endsWith(end)).map((p) => p.body)
  expect(body("/answer")).toEqual([
    { itemId: "i-decide", text: "초록으로 하겠습니다" },
    { itemId: "i-answer", text: "네, 어제 받았습니다" },
  ])
  expect(body("/review")).toEqual([
    { cardId: "rv-1", pick: { taskId: "t-a" }, pieceKeys: [`${ids[0]}#b0-15`] },
    { cardId: "rv-1", pick: "unsure", pieceKeys: [`${ids[1]}#b0-8`] },
    { cardId: "rv-2", pick: "none" },
  ])
  expect(body("/done")).toEqual([{ deck: "brief" }, { deck: "review" }])
})

// 지키는 것: 알림으로 열면(?today=1) 시트가 바로 뜨고 주소의 표시는 지운다. 폰은 아래 서랍, 대화 보기는 서랍 안에서 바뀌고 고르기 독이 아래에 떠 있다.
//          「답 받았어요」 는 글 없이 항목을 닫는다(POST /item)
test("폰 — 알림으로 열기 · 항목 닫기 · 대화 보기 독에서 고르기", { tag: "@chat" }, async ({ browser }) => {
  const page = await phone(browser)
  await quickLogin(page, USER)
  await setFlags(page, true)
  const { sheet, ids } = await fixture(page)
  sheet.brief[0].items.push({ ...sheet.brief[0].items[1], id: "i-wait", kind: "wait", to: { id: "p-사원1", name: "사원1" }, note: null })
  await mockSheet(page, sheet)
  const items: unknown[] = []
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/today-sheet/item")) items.push(r.postDataJSON())
  })

  await page.goto("/chat")
  await expect(page.locator('[data-today-entry="list"]')).toBeVisible({ timeout: 30_000 })
  await shot(page, "phone-1-entry")

  await page.goto("/chat?today=1")
  const sheetEl = page.locator('[data-today-sheet="brief"]')
  await expect(sheetEl).toBeVisible({ timeout: 30_000 })
  expect(new URL(page.url()).searchParams.has("today")).toBe(false)
  await shot(page, "phone-2-brief")
  await sheetEl.locator('[data-today-item="wait"]').getByRole("button", { name: "답 받았어요" }).click()
  await expect(sheetEl.locator('[data-today-item="wait"] [data-today-sent]')).toBeVisible()
  expect(items).toEqual([{ itemId: "i-wait", action: "resolved" }])

  await page.locator('[data-today-tab="review"]').click()
  const rv = page.locator('[data-today-sheet="review"]')
  await expect(rv.locator('[data-today-card="review"]')).toBeVisible()
  await shot(page, "phone-3-review")
  await rv.locator("[data-today-quote]").click()
  await expect(rv.locator(`[data-today-chat] [data-message-id="${ids[0]}"]`)).toBeVisible({ timeout: 15_000 })
  const dock = rv.locator("[data-today-dock]")
  await expect(dock).toBeVisible()
  await shot(page, "phone-4-peek")
  await dock.getByRole("button", { name: "시료 발송" }).click()
  // 고르면 대화를 닫고 다음 장으로
  await expect(rv.locator("[data-today-fact]")).toBeVisible()
  await shot(page, "phone-5-next")
  await page.context().close()
})

// 지키는 것: 스위치가 꺼져 있으면 입구도 시트도 없고 API 는 404 — 알림 주소(?today=1)로 와도 열리지 않는다
test("스위치 끔 — 아무것도 그리지 않는다", { tag: "@chat" }, async ({ page }) => {
  await quickLogin(page, USER)
  await setFlags(page, false)
  expect((await page.request.get("/api/today-sheet")).status()).toBe(404)
  expect((await page.request.get(`/api/today-sheet/conversation?roomId=${ROOM}&around=x`)).status()).toBe(404)
  await page.goto("/chat?today=1")
  await expect(page.locator('a[href$="/chat/default-room"]').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.locator("[data-today-entry]")).toHaveCount(0)
  await expect(page.locator("[data-today-sheet]")).toHaveCount(0)
})
