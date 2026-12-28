import { test } from "node:test"
import assert from "node:assert/strict"
import { instructedOnly, isMyTask, matchesTasksView, ownersOf, parseTasksScope, tasksHref, type ScopedTask } from "./tasks-view"

const sp = (s: string) => new URLSearchParams(s)

test("주소 → 범위: 없으면 내 업무, scope=company 는 회사, assignee 가 있으면 그 구성원", () => {
  assert.deepEqual(parseTasksScope(sp("")), { kind: "mine" })
  assert.deepEqual(parseTasksScope(sp("filter=stalled")), { kind: "mine" })
  assert.deepEqual(parseTasksScope(sp("scope=company")), { kind: "company" })
  assert.deepEqual(parseTasksScope(sp("scope=company&assignee=u2")), { kind: "member", id: "u2" })
})

test("범위 → 주소: 기본값은 적지 않고, 필터는 범위를 지킨다", () => {
  assert.equal(tasksHref({ kind: "mine" }, null), "/tasks")
  assert.equal(tasksHref({ kind: "mine" }, "stalled"), "/tasks?filter=stalled")
  assert.equal(tasksHref({ kind: "company" }, null), "/tasks?scope=company")
  assert.equal(tasksHref({ kind: "member", id: "u2" }, "due-today"), "/tasks?assignee=u2&filter=due-today")
  for (const href of ["/tasks", "/tasks?scope=company&filter=stalled", "/tasks?assignee=u9"]) {
    const q = new URL(href, "http://x").searchParams
    assert.equal(tasksHref(parseTasksScope(q), q.get("filter")), href)
  }
})

const task = (p: Partial<ScopedTask>): ScopedTask => ({ assigneeIds: [], instructorId: null, dueToday: false, stalled: false, unassigned: false, ...p })
const known = (id: string) => id === "u2"

test("내 업무는 내가 담당인 것만, 회사는 전부, 구성원은 그 사람 것만", () => {
  const mine = task({ assigneeIds: ["me"] })
  const theirs = task({ assigneeIds: ["u2"] })
  assert.equal(matchesTasksView(mine, { kind: "mine" }, null, "me", known), true)
  assert.equal(matchesTasksView(theirs, { kind: "mine" }, null, "me", known), false)
  assert.equal(matchesTasksView(theirs, { kind: "company" }, null, "me", known), true)
  assert.equal(matchesTasksView(theirs, { kind: "member", id: "u2" }, null, "me", known), true)
  assert.equal(matchesTasksView(mine, { kind: "member", id: "u2" }, null, "me", known), false)
  // 모르는 구성원은 회사로 본다
  assert.equal(matchesTasksView(mine, { kind: "member", id: "gone" }, null, "me", known), true)
})

test("필터는 범위 안에서 한 번 더 거르고, 담당 미배정만 범위를 넘는다", () => {
  const stalledMine = task({ assigneeIds: ["me"], stalled: true })
  const stalledTheirs = task({ assigneeIds: ["u2"], stalled: true })
  assert.equal(matchesTasksView(stalledMine, { kind: "mine" }, "stalled", "me", known), true)
  assert.equal(matchesTasksView(stalledTheirs, { kind: "mine" }, "stalled", "me", known), false)
  assert.equal(matchesTasksView(task({ assigneeIds: ["me"] }), { kind: "mine" }, "stalled", "me", known), false)
  const nobody = task({ unassigned: true })
  assert.equal(matchesTasksView(nobody, { kind: "mine" }, null, "me", known), false)
  assert.equal(matchesTasksView(nobody, { kind: "mine" }, "unassigned", "me", known), true)
})

test("구성원 목록은 받은 업무의 담당자에서 겹치지 않게, 나는 빼고", () => {
  const list = ownersOf(
    [{ owners: [{ id: "u2", name: "사원2" }, { id: "me", name: "나" }] }, { owners: [{ id: "u1", name: "사원1" }, { id: "u2", name: "사원2" }] }, {}],
    "me"
  )
  assert.deepEqual(list, [{ id: "u1", name: "사원1" }, { id: "u2", name: "사원2" }])
})

test("내 업무 — 담당이거나 지시한 업무. 둘 다여도 한 건, 지시만 한 업무에만 「지시」 표", () => {
  const known = () => true
  const owned = task({ assigneeIds: ["me"], instructorId: "boss" })
  const instructed = task({ assigneeIds: ["u2"], instructorId: "me" })
  const both = task({ assigneeIds: ["me"], instructorId: "me" })
  const other = task({ assigneeIds: ["u2"], instructorId: "boss" })
  const list = [owned, instructed, both, other]
  assert.deepEqual(list.filter((t) => matchesTasksView(t, { kind: "mine" }, null, "me", known)), [owned, instructed, both])
  assert.deepEqual(list.map((t) => isMyTask(t, "me")), [true, true, true, false])
  assert.deepEqual(list.map((t) => instructedOnly(t, "me")), [false, true, false, false])
  // 범위 안에서 「내가 지시」 · 「내가 담당」 필터로 다시 가른다
  assert.deepEqual(list.filter((t) => matchesTasksView(t, { kind: "mine" }, "i-assigned", "me", known)), [instructed, both])
  assert.deepEqual(list.filter((t) => matchesTasksView(t, { kind: "mine" }, "i-own", "me", known)), [owned, both])
  // 구성원 범위는 그대로 담당 기준
  assert.equal(matchesTasksView(instructed, { kind: "member", id: "me" }, null, "me", known), false)
})
