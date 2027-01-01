/** PC nav 접힘 — 저장값 읽기 · 받는 칸. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { WorkspaceLayoutPatchSchema, navCollapsedFrom } from "@/lib/nav-collapse"

test("저장값이 없거나 이상하면 펼침 — 기본은 지금처럼", () => {
  for (const v of [null, undefined, {}, [], "x", { navCollapsed: "true" }, { navCollapsed: 1 }]) assert.equal(navCollapsedFrom(v), false, JSON.stringify(v))
  assert.equal(navCollapsedFrom({ navCollapsed: true, archiveTabs: ["ip"] }), true)
  assert.equal(navCollapsedFrom({ navCollapsed: false }), false)
})

test("PATCH 는 적어 둔 칸만 받는다 — 다른 칸(아카이브 탭)은 못 바꾼다", () => {
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ navCollapsed: true }).success, true)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ navCollapsed: "yes" }).success, false)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ archiveTabs: [] }).success, false)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ boardMoveChildren: "with" }).success, true)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ boardMoveChildren: "always" }).success, false)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ nodes: { a: { x: 1, y: 2 } }, viewport: { x: 0, y: 0, zoom: 1 } }).success, true)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({ nodes: {}, viewport: null }).success, true)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse({}).success, false)
  assert.equal(WorkspaceLayoutPatchSchema.safeParse(null).success, false)
})
