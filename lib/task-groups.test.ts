/**
 * 업무 목록 · 보드의 위계 묶기 — 순서 · 접힘 · 머리 · 볼 수 없는 상위. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { ancestorIds, groupRows, isOverdue, restTasks, sectionCounts, visibleParentIds, type GroupParents, type GroupRow } from "./task-groups"

const NOW = new Date(2026, 11, 30, 10)
const day = (d: number) => new Date(2026, 11, d, 18).toISOString()

type T = { id: string; parentId: string | null; status: string; deadline: string | null }
const t = (id: string, parentId: string | null = null, status = "TODO", deadline: string | null = null): T => ({ id, parentId, status, deadline })
const parentsOf = (all: T[]): GroupParents => new Map(all.map((x) => [x.id, { id: x.id, name: `이름${x.id}`, parentId: x.parentId }]))

const ALL = () => true
const NONE = () => false
/** 「  -C」 꼴 — 들여쓰기 · 머리는 [ ] */
const draw = (rows: GroupRow<T>[]) => rows.map((r) => "-".repeat(r.depth) + (r.kind === "head" ? `[${r.id}]` : r.id))
const rowsOf = (tasks: T[], all = tasks, isOpen: (id: string, kind: "task" | "head") => boolean = ALL, order: "urgent" | "received" = "urgent") =>
  groupRows(tasks, parentsOf(all), { order, isOpen, now: NOW })

test("위계가 없으면 지금과 같은 순서 — 상태 → 마감 → 받은 순서", () => {
  const tasks = [t("a"), t("b", null, "DONE"), t("c", null, "IN_PROGRESS", day(31)), t("d", null, "IN_PROGRESS", day(30)), t("e"), t("f", null, "REVIEW"), t("g", null, "TODO", day(31))]
  assert.deepEqual(draw(rowsOf(tasks)), ["d", "c", "f", "g", "a", "e", "b"])
  assert.deepEqual(draw(rowsOf(tasks, tasks, ALL, "received")), ["a", "b", "c", "d", "e", "f", "g"])
  assert.ok(rowsOf(tasks).every((r) => r.below === 0 && !r.open && r.depth === 0))
})

test("하위 · 손자는 상위 밑에 단계대로, 접으면 상위만", () => {
  const tasks = [t("G", "C"), t("C", "R"), t("x"), t("R")]
  assert.deepEqual(draw(rowsOf(tasks)), ["R", "-C", "--G", "x"])
  const folded = rowsOf(tasks, tasks, NONE)
  assert.deepEqual(draw(folded), ["R", "x"])
  assert.equal(folded[0].below, 2)
  // 상위만 펼치면 손자는 아직 접혀 있다
  assert.deepEqual(draw(rowsOf(tasks, tasks, (id) => id === "R")), ["R", "-C", "x"])
})

test("접힌 묶음도 하위 지연을 센다 — 완료한 하위 · 오늘 마감은 지연이 아니다", () => {
  const tasks = [t("R", null, "TODO", day(1)), t("a", "R", "TODO", day(29)), t("b", "R", "DONE", day(1)), t("c", "R", "TODO", day(30))]
  const [r] = rowsOf(tasks, tasks, NONE)
  assert.equal(r.below, 3)
  assert.equal(r.overdueBelow, 1)
  assert.equal(isOverdue(tasks[0], NOW), true)
  assert.equal(isOverdue(tasks[3], NOW), false)
})

test("묶음은 가장 급한 상태 구획에 — 상위가 완료여도 안 끝난 하위가 완료에 묻히지 않는다", () => {
  const tasks = [t("R", null, "DONE"), t("C", "R", "TODO"), t("G", "C", "IN_PROGRESS"), t("d", null, "DONE"), t("w", null, "TODO")]
  const rows = rowsOf(tasks, tasks, NONE)
  assert.deepEqual(rows.map((r) => [r.id, r.section]), [["R", "IN_PROGRESS"], ["w", "TODO"], ["d", "DONE"]])
  assert.deepEqual([...sectionCounts(rows)], [["IN_PROGRESS", 3], ["TODO", 1], ["DONE", 1]])
  // 펼쳐도 구획과 건수는 그대로
  const open = rowsOf(tasks)
  assert.ok(open.slice(0, 3).every((r) => r.section === "IN_PROGRESS"))
  assert.deepEqual([...sectionCounts(open)], [...sectionCounts(rows)])
})

test("묶음의 마감은 안 끝난 업무에서 — 끝난 하위의 옛 마감이 순서를 당기지 않는다", () => {
  const tasks = [t("R", null, "TODO"), t("old", "R", "DONE", day(1)), t("x", null, "TODO", day(30))]
  assert.deepEqual(draw(rowsOf(tasks, tasks, NONE)), ["x", "R"])
  const due = [t("x", null, "TODO", day(31)), t("R", null, "TODO"), t("c", "R", "TODO", day(30))]
  assert.deepEqual(draw(rowsOf(due, due, NONE)), ["R", "x"])
})

test("하위만 걸리면 상위는 이름뿐인 머리 — 건수에 세지 않는다", () => {
  const all = [t("R", null, "IN_PROGRESS"), t("a", "R"), t("b", "R"), t("x")]
  const rows = rowsOf([all[1], all[2], all[3]], all)
  assert.deepEqual(draw(rows), ["[R]", "-a", "-b", "x"])
  assert.equal(rows[0].kind === "head" && rows[0].name, "이름R")
  // 머리의 구획은 걸린 하위에서 — 걸리지 않은 상위의 상태를 따르지 않는다
  assert.equal(rows[0].section, "TODO")
  assert.deepEqual([...sectionCounts(rows)], [["TODO", 3]])
  assert.equal(restTasks(rows, 0), 3)
  assert.equal(restTasks(rows, 2), 2)
})

test("머리는 바로 위 상위만 — 그 위 조상은 달지 않고, 걸린 조상이 있으면 그 밑에 둔다", () => {
  const all = [t("A"), t("B", "A"), t("C", "B"), t("D", "C")]
  assert.deepEqual(draw(rowsOf([all[3]], all)), ["[C]", "-D"])
  assert.deepEqual(draw(rowsOf([all[0], all[3]], all)), ["A", "-[C]", "--D"])
})

test("거부 — 받은 업무에 없는 상위는 id 를 보내지 않고, 이름도 머리도 만들지 않는다", () => {
  // H 는 「참여자만」 · 보관 · 인턴 범위 밖이라 받은 줄에 없다. R 은 H 의 상위로 보인다
  const rows = [{ id: "R", parentTaskId: null }, { id: "g", parentTaskId: "H" }, { id: "c", parentTaskId: "R" }]
  assert.deepEqual([...visibleParentIds(rows)], [["R", null], ["g", null], ["c", "R"]])
  // 상위 id 가 잘못 남아 있어도 머리가 생기지 않고 업무는 맨 위에 남는다
  const g = t("g", "H")
  assert.deepEqual(draw(groupRows([g], new Map(), { order: "urgent", isOpen: ALL, now: NOW })), ["g"])
})

test("보드 — 상위를 다른 열로 옮기면 남은 하위는 머리 밑에, 받은 순서로 옮긴 카드가 앞에", () => {
  const all = [t("x"), t("R"), t("a", "R"), t("b", "R")]
  assert.deepEqual(draw(rowsOf(all, all, NONE, "received")), ["x", "R"])
  // R 이 다른 열로 갔다
  const left = all.filter((v) => v.id !== "R")
  assert.deepEqual(draw(rowsOf(left, all, (_, kind) => kind === "head", "received")), ["x", "[R]", "-a", "-b"])
  // b 를 맨 앞으로 받으면(applyMoves) 묶음째 앞에 서고 b 가 첫 하위다
  const moved = [all[3], all[0], all[1], all[2]]
  assert.deepEqual(draw(rowsOf(moved, all, ALL, "received")), ["R", "-b", "-a", "x"])
})

test("상위 관계에 고리가 있어도 업무가 빠지지 않는다", () => {
  const tasks = [t("a", "b"), t("b", "a"), t("c", "a"), t("s", "s")]
  const ids = rowsOf(tasks).map((r) => r.id)
  assert.deepEqual([...ids].sort(), ["a", "b", "c", "s"])
  assert.deepEqual(ancestorIds("a", parentsOf(tasks)), ["b"])
})

test("업무 1000건 · 깊은 위계도 한 프레임 안팎", () => {
  const tasks = Array.from({ length: 1000 }, (_, i) => t(`n${i}`, i % 5 === 0 ? null : `n${i - 1}`, ["TODO", "DONE", "IN_PROGRESS"][i % 3], i % 2 ? day((i % 30) + 1) : null))
  const parents = parentsOf(tasks)
  const from = performance.now()
  const rows = groupRows(tasks, parents, { order: "urgent", isOpen: ALL, now: NOW })
  const ms = performance.now() - from
  assert.equal(rows.length, 1000)
  assert.ok(ms < 100, `${ms.toFixed(1)}ms`)
})
