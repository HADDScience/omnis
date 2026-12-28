// 아카이브 하위 탭 고르기(폰 막대). 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { activeArchiveKey, ARCHIVE_ITEMS, archiveKeysFor, defaultSlots, archiveEntryKey, displaySlots, lastFrom, mergeVisible, movePinned, normalizeSlots, pcTabs, pinnedFrom, replaceSlot, sheetChoices, slotCount, togglePin } from "./archive-tabs"

test("지금 화면의 하위 탭 — 지식 카드는 국가과제 · 인증 · 시놀로지 밖의 /omnis", () => {
  assert.equal(activeArchiveKey("/omnis"), "cards")
  assert.equal(activeArchiveKey("/omnis/abc"), "cards")
  assert.equal(activeArchiveKey("/omnis/grants/board"), "grants")
  assert.equal(activeArchiveKey("/omnis/certs"), "certs")
  assert.equal(activeArchiveKey("/omnis/nas"), "nas")
  assert.equal(activeArchiveKey("/omnis/meetings"), "meetings")
  assert.equal(activeArchiveKey("/omnis/meetings/abc"), "meetings")
  assert.equal(activeArchiveKey("/omnis/applications"), "applications")
  assert.equal(activeArchiveKey("/omnis/applications/jobs/intern-2026"), "applications")
  assert.equal(activeArchiveKey("/ip/register"), "ip")
  assert.equal(activeArchiveKey("/crm/orgs"), "crm")
  assert.equal(activeArchiveKey("/chat"), null)
  assert.equal(activeArchiveKey("/ipx"), null)
  assert.equal(ARCHIVE_ITEMS.length, 8)
})

test("칸 수 — 폰 폭에 맞춰 넷, 좁으면 셋", () => {
  assert.equal(slotCount(390), 4)
  assert.equal(slotCount(360), 4)
  assert.equal(slotCount(320), 3)
  assert.deepEqual(defaultSlots(4), ["cards", "grants", "certs", "nas"])
})

test("저장값 다듬기 — 모르는 키 · 겹침을 버리고 모자라면 채운다, 넘치면 자른다", () => {
  assert.deepEqual(normalizeSlots(["crm", "ip", "crm", "bogus"], 4), ["crm", "ip", "cards", "grants"])
  assert.deepEqual(normalizeSlots(null, 3), ["cards", "grants", "certs"])
  assert.deepEqual(normalizeSlots(["crm", "ip", "nas", "certs", "grants"], 3), ["crm", "ip", "nas"])
})

test("지금 탭이 막대에 없으면 마지막 칸에 잠시 보인다 — 저장값은 그대로", () => {
  const slots = ["cards", "grants", "certs", "nas"] as const
  assert.deepEqual(displaySlots(slots, "crm"), ["cards", "grants", "certs", "crm"])
  assert.deepEqual(displaySlots(slots, "grants"), [...slots])
  assert.deepEqual(displaySlots(slots, null), [...slots])
})

test("시트에는 막대에 없는 탭만", () => {
  const member = archiveKeysFor({ hrReviewer: false })
  assert.deepEqual(sheetChoices(["cards", "grants", "certs", "nas"], member), ["ip", "crm", "meetings"])
  assert.deepEqual(sheetChoices(["crm", "grants", "ip", "nas"], member), ["cards", "certs", "meetings"])
  // 채용 담당에게만 지원서함이 후보로 나온다
  assert.deepEqual(sheetChoices(["cards", "grants", "certs", "nas"], archiveKeysFor({ hrReviewer: true })), ["ip", "crm", "meetings", "applications"])
})

test("지원서함은 채용 담당에게만 — 저장값에 남아 있어도(담당에서 빠짐) 띠 · 막대 · 들어가는 탭에 나오지 않는다", () => {
  const member = archiveKeysFor({ hrReviewer: false })
  const hr = archiveKeysFor({ hrReviewer: true })
  assert.equal(member.includes("applications"), false)
  assert.equal(hr.at(-1), "applications")
  assert.deepEqual(pinnedFrom(["applications", "ip"], member), ["ip"])
  assert.deepEqual(pinnedFrom(["applications", "ip"], hr), ["applications", "ip"])
  assert.deepEqual(normalizeSlots(["applications", "ip"], 4, member), ["ip", "cards", "grants", "certs"])
  assert.equal(pcTabs(["applications", "ip"], member).some((t) => t.key === "applications"), false)
  assert.equal(pcTabs([], hr).length, 8)
  assert.equal(archiveEntryKey("applications", ["applications", "ip"], member), "ip")
  assert.equal(archiveEntryKey("applications", ["applications", "ip"], hr), "applications")
  // 저장한 적 없는 사람의 기본 칸은 그대로 — 지원서함은 목록 맨 뒤라 앞 칸을 밀어내지 않는다
  assert.deepEqual(normalizeSlots(null, 4, hr), ["cards", "grants", "certs", "nas"])
})

test("어느 칸이든 — 지금 탭이 있는 그 칸만 고른 탭으로 바뀌고, 다른 칸과 순서는 그대로", () => {
  const slots = ["cards", "grants", "certs", "nas"] as const
  slots.forEach((cur, i) => {
    for (const pick of sheetChoices(slots)) {
      const next = replaceSlot(slots, cur, pick)
      assert.equal(next[i], pick, `${i + 1}번째 칸(${cur}) → ${pick}`)
      next.forEach((k, j) => j !== i && assert.equal(k, slots[j], `${j + 1}번째 칸은 그대로`))
      // 바뀐 뒤 보이는 칸도 같다 — 고른 탭이 곧 지금 탭이라 마지막 칸에 끼어드는 것이 없다
      assert.deepEqual(displaySlots(next, pick), next)
    }
  })
  // 이미 막대에 있는 탭이면 그대로
  assert.deepEqual(replaceSlot(slots, "grants", "nas"), [...slots])
  // 지금 탭이 칸에 없으면(주소로 바로 들어와 마지막 칸에 잠시 보이는 탭) 칸 구성은 그대로 — 임시 화면이 구성을 덮지 않는다
  assert.deepEqual(replaceSlot(slots, "ip", "crm"), [...slots])
})

test("고정한 탭 — 저장값 그대로(채우지 않음), 저장한 적이 없으면 기본 넷", () => {
  assert.deepEqual(pinnedFrom(undefined), ["cards", "grants", "certs", "nas"])
  assert.deepEqual(pinnedFrom(["crm", "x", "crm", "ip", "cards", "nas", "grants"]), ["crm", "ip", "cards", "nas", "grants"])
  assert.deepEqual(pinnedFrom([]), [])
  // 폰은 앞에서부터 칸 수만큼, 모자라면 목록 순서로 채운다
  assert.deepEqual(normalizeSlots(pinnedFrom(["crm", "ip", "cards", "nas", "grants"]), 4), ["crm", "ip", "cards", "nas"])
  assert.deepEqual(normalizeSlots(pinnedFrom(["ip"]), 3), ["ip", "cards", "grants"])
})

test("폰에서 칸을 바꿔도 PC 에서 더 고정한 탭은 남는다", () => {
  const pinned = pinnedFrom(["crm", "ip", "cards", "nas", "grants"])
  const visible = replaceSlot(normalizeSlots(pinned, 4), "ip", "certs")
  assert.deepEqual(visible, ["crm", "certs", "cards", "nas"])
  assert.deepEqual(mergeVisible(pinned, visible), ["crm", "certs", "cards", "nas", "grants"])
  // 뒤에 고정돼 있던 탭을 막대로 꺼내면 뒤에서는 빠진다
  assert.deepEqual(mergeVisible(pinned, ["crm", "grants", "cards", "nas"]), ["crm", "grants", "cards", "nas"])
})

test("PC 띠 — 볼 수 있는 탭 모두, 고정한 탭이 같은 순서로 앞에 · 나머지는 목록 순서로 뒤에", () => {
  const member = archiveKeysFor({ hrReviewer: false })
  assert.deepEqual(pcTabs(["ip", "crm"], member).map((t) => `${t.key}${t.pinned ? "*" : ""}`), ["ip*", "crm*", "cards", "grants", "certs", "nas", "meetings"])
  assert.equal(pcTabs([], member).length, 7)
})

test("고정 · 해제 · 끌어 순서 바꾸기", () => {
  assert.deepEqual(togglePin(["ip", "crm"], "nas"), ["ip", "crm", "nas"])
  assert.deepEqual(togglePin(["ip", "crm"], "ip"), ["crm"])
  assert.deepEqual(movePinned(["cards", "grants", "certs", "nas"], "nas", 0), ["nas", "cards", "grants", "certs"])
  assert.deepEqual(movePinned(["cards", "grants", "certs"], "cards", 9), ["grants", "certs", "cards"])
  assert.deepEqual(movePinned(["cards"], "ip", 0), ["cards"])
})

test("아카이브에 들어가기 — 마지막으로 본 탭, 고정에 없거나 기록이 없으면 고정한 탭의 첫 칸(지식 카드 기본값이 아니다)", () => {
  // 사람이 지식 카드를 칸에서 뺐다
  const pinned = ["grants", "crm", "ip", "nas"] as const
  assert.equal(archiveEntryKey("crm", pinned), "crm")
  assert.equal(archiveEntryKey(null, pinned), "grants")
  // 주소로 지식 카드에 직접 들어갔다 나온 뒤 — 지식 카드는 고정에 없으니 첫 칸
  assert.equal(archiveEntryKey("cards", pinned), "grants")
  assert.equal(archiveEntryKey(null, []), "cards")
  assert.equal(lastFrom("crm"), "crm")
  assert.equal(lastFrom("x"), null)
  // 그 사이 막대는 지식 카드를 마지막 칸에 잠시 보이지만 구성은 그대로다
  assert.deepEqual(displaySlots([...pinned], "cards"), ["grants", "crm", "ip", "cards"])
  assert.deepEqual(replaceSlot([...pinned], "cards", "certs"), [...pinned])
})
