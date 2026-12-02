// 아카이브 하위 탭 고르기(폰 막대). 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { activeArchiveKey, ARCHIVE_ITEMS, defaultSlots, displaySlots, normalizeSlots, replaceSlot, sheetChoices, slotCount } from "./archive-tabs"

test("지금 화면의 하위 탭 — 지식 카드는 국가과제 · 인증 · 시놀로지 밖의 /omnis", () => {
  assert.equal(activeArchiveKey("/omnis"), "cards")
  assert.equal(activeArchiveKey("/omnis/abc"), "cards")
  assert.equal(activeArchiveKey("/omnis/grants/board"), "grants")
  assert.equal(activeArchiveKey("/omnis/certs"), "certs")
  assert.equal(activeArchiveKey("/omnis/nas"), "nas")
  assert.equal(activeArchiveKey("/ip/register"), "ip")
  assert.equal(activeArchiveKey("/crm/orgs"), "crm")
  assert.equal(activeArchiveKey("/chat"), null)
  assert.equal(activeArchiveKey("/ipx"), null)
  assert.equal(ARCHIVE_ITEMS.length, 6)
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

test("시트에는 막대에 없는 탭만, 고르면 지금 탭 칸이 바뀐다", () => {
  const shown = ["cards", "grants", "certs", "nas"] as const
  assert.deepEqual(sheetChoices(shown), ["ip", "crm"])
  assert.deepEqual(replaceSlot(shown, "grants", "crm"), ["cards", "crm", "certs", "nas"])
  // 지금 탭이 칸에 없으면 마지막 칸
  assert.deepEqual(replaceSlot(shown, "ip", "crm"), ["cards", "grants", "certs", "crm"])
  // 이미 있는 탭이면 그대로
  assert.deepEqual(replaceSlot(shown, "grants", "nas"), [...shown])
})
