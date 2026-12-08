// 방별 수집 규칙. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { canManageCollect, effectiveCollect, isCollectKind } from "./room-collect-rules"

test("값이 없으면 지금 동작 — 전사방만 켬", () => {
  assert.equal(effectiveCollect({ kind: "COMPANY", collect: null }), true)
  assert.equal(effectiveCollect({ kind: "GROUP", collect: null }), false)
  assert.equal(effectiveCollect({ kind: "DM", collect: null }), false)
})

test("정한 값을 따른다 · 옴니스 1:1 은 방마다 두지 않는다", () => {
  assert.equal(effectiveCollect({ kind: "COMPANY", collect: false }), false)
  assert.equal(effectiveCollect({ kind: "GROUP", collect: true }), true)
  assert.equal(effectiveCollect({ kind: "DM", collect: true }), true)
  assert.equal(effectiveCollect({ kind: "OMNIS_DM", collect: true }), false)
  assert.equal(isCollectKind("OMNIS_DM"), false)
  assert.equal(isCollectKind("TASK"), false)
})

test("바꿀 수 있는 사람 — 전사방은 관리자, 단톡방 · 1:1 은 참여자", () => {
  assert.equal(canManageCollect({ kind: "COMPANY" }, { isMember: true, isAdmin: false }), false)
  assert.equal(canManageCollect({ kind: "COMPANY" }, { isMember: false, isAdmin: true }), true)
  assert.equal(canManageCollect({ kind: "GROUP" }, { isMember: true, isAdmin: false }), true)
  assert.equal(canManageCollect({ kind: "GROUP" }, { isMember: false, isAdmin: true }), false)
  assert.equal(canManageCollect({ kind: "DM" }, { isMember: true, isAdmin: false }), true)
  assert.equal(canManageCollect({ kind: "OMNIS_DM" }, { isMember: true, isAdmin: true }), false)
})
