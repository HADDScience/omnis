// 지시한 방에 올려도 되는가 · 방 밖으로 새지 않게 하는 조건(lib/task-origin.ts, 2026-12-30)
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { canPostInOrigin } from "./task-origin"
import { internMessageWhere, type InternScope } from "./access/principal"

test("공개 업무는 어느 방에서 지시해도 그 방에 올린다", () => {
  for (const kind of ["COMPANY", "GROUP", "DM"] as const) assert.equal(canPostInOrigin({ kind, memberIds: ["a", "b", "c"] }, "PUBLIC", ["a"]), true, kind)
})

test("「참여자만」 업무는 1:1 에서 두 사람이 모두 참여자일 때만 그 방에 올린다", () => {
  assert.equal(canPostInOrigin({ kind: "DM", memberIds: ["a", "b"] }, "MEMBERS", ["a", "b"]), true)
  assert.equal(canPostInOrigin({ kind: "DM", memberIds: ["a"] }, "MEMBERS", ["a", "b"]), true, "나와의 대화")
  assert.equal(canPostInOrigin({ kind: "DM", memberIds: ["a", "b"] }, "MEMBERS", ["a", "c"]), false, "상대가 담당이 아니다")
  // 단톡방은 나중에 사람을 초대할 수 있다 — 지금 전원이 참여자여도 올리지 않는다
  assert.equal(canPostInOrigin({ kind: "GROUP", memberIds: ["a", "b"] }, "MEMBERS", ["a", "b"]), false)
  assert.equal(canPostInOrigin({ kind: "COMPANY", memberIds: [] }, "MEMBERS", ["a", "b"]), false)
})

test("단톡방 · 1:1 의 지시 글에는 taskId 를 달지 않는다", () => {
  assert.match(readFileSync("lib/task-origin.ts", "utf8"), /post\(roomId, text, "NORMAL", isPrivate \? null : task\.id\)/)
})

test("인턴 범위의 업무 글은 전사방 · 업무방 글만 — 업무에 이은 단톡방 · 1:1 글은 그 방 참여자만", () => {
  const scope = { taskIds: new Set(["t"]), grantedRoomIds: new Set<string>() } as unknown as InternScope
  const byTask = (internMessageWhere("u", scope).OR as Record<string, unknown>[]).find((w) => "taskId" in w)
  assert.deepEqual(byTask, { taskId: { in: ["t"] }, room: { kind: { in: ["COMPANY", "TASK"] } } })
})
