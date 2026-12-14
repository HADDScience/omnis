import { type Locator, type Page, expect } from "@playwright/test"

/**
 * 사용자가 하려는 일 하나 = 함수 하나. spec 은 버튼을 직접 찾지 않고 이 함수를 부른다.
 *
 * 화면 구조가 바뀌면(버튼을 옮기거나 탭을 합치면) 이 파일만 고친다. 2026-10-28 사이드바를 걷을 때
 * 「검색 ⌘K 버튼을 누른다」 같은 위치 묶인 코드가 spec 9개에 흩어져 있어, 하나씩 고치다 테스트의
 * 목적까지 바꿔 버린 일이 있었다(mydocs/plans/2026-10-29-e2e-guard.md).
 *
 * 이름은 동작이 아니라 의도로 짓는다 — 「검색 버튼 클릭」 이 아니라 「검색 열기」.
 */

type Tab = "업무" | "캘린더" | "아카이브"

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768

/**
 * 주 메뉴(떠 있는 nav)의 탭으로 옮긴다.
 * 폰에서 아카이브에 들어가 있으면 막대가 아카이브 하위 탭 막대로 바뀌어 있다(floating-nav.tsx) — ← 로 원래 막대에 돌아온 뒤 고른다.
 * 아카이브는 마지막으로 본 하위 탭으로 간다(hooks/use-archive-slots.ts useArchiveEntry) — 어느 하위 탭이든 아카이브다.
 * 지식 카드로 들어가야 하는 시험은 resetArchiveTabs 를 먼저 부른다
 */
export async function gotoTab(page: Page, tab: Tab) {
  const path = { 업무: "/tasks", 캘린더: "/calendar", 아카이브: "/(omnis|ip|crm)(/[^?]*)?" }[tab]
  const nav = page.getByRole("navigation", { name: "주 메뉴" }).filter({ visible: true })
  const back = nav.locator("[data-archive-back]")
  if (tab !== "아카이브" && isPhone(page) && (await nav.locator("[data-archive-tabs]").count()) > 0) {
    await back.click()
    await expect(nav.locator("[data-archive-tabs]")).toHaveCount(0)
  }
  await nav.getByRole("link", { name: tab, exact: true }).click()
  await page.waitForURL(new RegExp(`${path}(\\?|$)`))
}

/** 마이(계정·설정) 화면으로 — 화면 안에서 옮겨 간다(page.goto 는 작성 중인 상태를 지운다) */
export async function openMy(page: Page) {
  await page.getByRole("link", { name: /^마이/ }).filter({ visible: true }).first().click()
  await page.waitForURL("**/settings")
}

/**
 * 오른쪽 대화 패널 열기(이미 열려 있으면 그대로) — 메시지 입력창을 돌려준다.
 * 패널은 오른쪽 아래 둥근 단추(「대화 패널 열기」)가 연다. 그 단추는 채팅 화면에서는 숨으므로 업무 화면으로 옮겨 간다.
 * 폰(md 미만)에는 패널이 없다(2026-11-04) — 같은 입력창이 있는 전사방으로 간다.
 */
export async function openChatPanel(page: Page) {
  const input = page.getByPlaceholder("메시지 입력...  / 명령 · @ 사람 · # 업무")
  if (!(await input.isVisible())) {
    if (isPhone(page)) {
      await page.goto("/chat/default-room")
      await expect(input).toBeVisible({ timeout: 30_000 })
      return input
    }
    if (new URL(page.url()).pathname.startsWith("/chat")) await page.goto("/tasks")
    await page.getByRole("button", { name: /^대화 패널 열기/ }).click()
    // 패널은 폰 채팅 탭과 같은 방 목록으로 열린다(2026-11-11) — 같은 입력창이 있는 전사방으로 들어간다
    await page.locator('aside[aria-label="대화 패널"] a[href$="/chat/default-room"]').first().click()
  }
  await expect(input).toBeVisible()
  return input
}

/** 온보딩 튜토리얼을 처음부터 다시 본다(마이 화면) */
export async function replayTutorial(page: Page) {
  await openMy(page)
  await page.getByRole("button", { name: "온보딩 튜토리얼 다시 보기" }).click()
}

/** 업무 보기 바꾸기 */
export async function switchTasksView(page: Page, view: "목록" | "보드" | "관계도") {
  await page.getByRole("button", { name: view, exact: true }).click()
}

/** 「멈춤」 필터 — 켜져 있으면 툴바의 필터 칩(×)으로 풀고, 꺼져 있으면 필터 메뉴에서 고른다 */
export async function toggleStalledTasks(page: Page) {
  const active = page.getByRole("link", { name: "멈춰 있는 업무 필터 해제" })
  if (await active.isVisible()) await active.click()
  else await pickTasksFilter(page, "멈춤")
}

/** 업무 툴바 필터 메뉴에서 하나 고르기 */
export async function pickTasksFilter(page: Page, label: "전체" | "멈춤" | "오늘 마감" | "내가 지시한 업무") {
  await page.getByRole("button", { name: /필터/ }).click()
  await page.getByRole("menuitem", { name: label, exact: true }).click()
}

/** 업무 보는 범위 — 제목 자리의 「내 업무 ▾」 에서 고른다. 구성원은 「더보기」 를 펼쳐 고른다 */
export async function pickTasksScope(page: Page, label: "내 업무" | "회사" | { member: string }) {
  await page.locator("[data-tasks-scope]").click()
  if (typeof label === "string") return page.getByRole("menuitem", { name: label, exact: true }).click()
  await page.getByRole("menuitem", { name: "더보기" }).click()
  await page.getByRole("menuitem", { name: label.member }).click()
}

/** 회사 「업무 현황」 시트 열기 — 제목줄 진척도 메뉴 안에 있다 */
export async function openTasksOverview(page: Page) {
  await page.locator("[data-header-progress]").click()
  await page.getByRole("menuitem", { name: "업무 현황" }).click()
}

/** 지금 목록에 보이는 업무 건수(툴바 「N건」) */
export async function visibleTaskCount(page: Page) {
  const text = await page.locator("[data-task-count]").textContent()
  return Number(text?.replace(/\D/g, ""))
}

/**
 * 담당 고르기(여러 명) — 칩을 눌러 넣고 빼고 「저장」(또는 「n명 지정」). 업무 상세 칸 · 목록 팝오버 · 폰 시트가 같은 칩이다.
 * names 의 사람 칩을 차례로 누른 뒤 저장 단추를 누른다. tap 이면 폰.
 */
export async function chooseAssignees(scope: Locator, names: string[], opts: { tap?: boolean } = {}) {
  for (const name of names) {
    const chip = scope.getByRole("button", { name, exact: true })
    if (opts.tap) await chip.tap()
    else await chip.click()
  }
  const save = scope.locator("[data-quick-assign-save]")
  if (opts.tap) await save.tap()
  else await save.click()
}

/**
 * 아카이브 「고정한 탭」 · 마지막으로 본 탭을 처음으로 — 서버 설정과 기기 사본을 비운다. 그 뒤 아카이브는 고정한 탭의 첫 칸(지식 카드)으로 간다.
 * 이미 연 화면은 사본을 메모리에 들고 있어 새로 연다(reload)
 */
export async function resetArchiveTabs(page: Page) {
  await page.request.put("/api/workspace-layout", { data: { layout: {} } })
  // 아카이브 막대로 지식재산권에 들르는 시험이 많다 — 첫 방문 튜토리얼(components/ip/tutorial.tsx)이 막대를 가리지 않게 본 것으로 둔다
  await page.request.post("/api/ip/prefs", { headers: { "sec-fetch-site": "same-origin" }, data: { tutorialSeen: true } })
  await page.evaluate(() => {
    localStorage.removeItem("omnis.archiveTabs")
    localStorage.removeItem("omnis.archiveLast")
  })
  await page.reload()
}

/**
 * 입력창 ＋ 메뉴에서 「회의록」 시트를 연다 — PC 는 메뉴 항목, 터치 폰은 아래 ＋ 시트의 항목(components/chat/meeting-note-sheet.tsx).
 * 열린 시트를 돌려준다
 */
export async function openMeetingNote(page: Page) {
  const plus = page.locator('[data-composer-pill] button[aria-label="추가"]').first()
  if (isPhone(page)) {
    await plus.tap()
    await page.locator("[data-composer-plus-sheet]").getByRole("button", { name: "회의록" }).tap()
  } else {
    await plus.click()
    await page.getByRole("menuitem", { name: "회의록" }).click()
  }
  const sheet = page.locator("[data-meeting-sheet]")
  await expect(sheet).toBeVisible()
  return sheet
}
