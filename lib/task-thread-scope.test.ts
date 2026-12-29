/**
 * 상위 업무 스레드에 섞을 하위 업무 — 거부되어야 하는 경우를 먼저 본다. 실행: pnpm test:unit
 *
 * 나무: R(상위, 공개)
 *   ├ A(공개) ─ A1(공개) ─ A11(공개)        손자 · 증손까지
 *   ├ M(참여자만, 지시자 u-boss · 담당 u-mem) ─ M1(공개)   못 보는 업무 아래는 내려가지 않는다
 *   ├ P(참여자만, 담당 u-me)                 참여자면 섞는다
 *   └ X(공개)                                인턴 범위 밖
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { collectThreadTasks, tagThreadMessages, threadTaskWhere, type ThreadTaskRow } from "./task-thread-scope"

const row = (id: string, parentTaskId: string, extra: Partial<ThreadTaskRow> = {}): ThreadTaskRow => ({
  id,
  name: `업무 ${id}`,
  slug: `t-${id.toLowerCase()}`,
  parentTaskId,
  visibility: "PUBLIC",
  instructorId: "u-boss",
  assignees: [],
  ...extra,
})

const TREE: ThreadTaskRow[] = [
  row("A", "R"),
  row("A1", "A"),
  row("A11", "A1"),
  row("M", "R", { visibility: "MEMBERS", assignees: [{ userId: "u-mem" }] }),
  row("M1", "M"),
  row("P", "R", { visibility: "MEMBERS", assignees: [{ userId: "u-me" }] }),
  row("X", "R"),
]

/** 가짜 DB — 부모 id 묶음으로 한 단계씩. 몇 번 불렸는지도 센다 */
function fakeDb(rows: ThreadTaskRow[]) {
  const calls: string[][] = []
  const children = async (parentIds: string[]) => {
    calls.push([...parentIds])
    return rows.filter((r) => r.parentTaskId && parentIds.includes(r.parentTaskId))
  }
  return { children, calls }
}

const ids = async (viewer: Parameters<typeof collectThreadTasks>[1], rows = TREE) =>
  (await collectThreadTasks("R", viewer, fakeDb(rows).children)).ids.sort()

// ─── 거부되어야 하는 경우 ─────────────────────────────

test("거부 — 참여자가 아닌 「참여자만」 하위 업무의 글은 섞지 않는다", async () => {
  const got = await ids({ userId: "u-other", internTaskIds: null })
  assert.ok(!got.includes("M"), "M 은 u-other 가 참여자가 아니다")
})

test("거부 — 못 보는 하위 업무 아래(손자)는 공개라도 내려가지 않는다", async () => {
  const got = await ids({ userId: "u-other", internTaskIds: null })
  assert.ok(!got.includes("M1"), "M 을 못 보면 M1 도 섞지 않는다")
})

test("거부 — 관리자라도 참여자가 아니면 「참여자만」 업무는 섞지 않는다", async () => {
  // 역할은 보지 않는다 — lib/task-visibility.ts 와 같은 규칙
  const got = await ids({ userId: "u-admin", internTaskIds: null })
  assert.ok(!got.includes("M") && !got.includes("P"))
})

test("거부 — 인턴은 범위 밖 하위 업무를 섞지 않는다(공개 업무라도)", async () => {
  const got = await ids({ userId: "u-intern", internTaskIds: new Set(["R", "A", "A1"]) })
  assert.deepEqual(got, ["A", "A1", "R"])
  assert.ok(!got.includes("X") && !got.includes("A11"))
})

test("거부 — 인턴 범위 안이라도 「참여자만」 이면서 참여자가 아니면 섞지 않는다", async () => {
  const got = await ids({ userId: "u-intern", internTaskIds: new Set(["R", "M", "M1"]) })
  assert.deepEqual(got, ["R"])
})

test("거부 — 부르는 쪽이 뿌리를 볼 수 없다고 했으면(none) 아무것도 모으지 않는다", async () => {
  const db = fakeDb(TREE)
  const got = await collectThreadTasks("R", null, db.children)
  assert.deepEqual(got.ids, [])
  assert.equal(db.calls.length, 0)
})

// ─── 섞는 경우 ────────────────────────────────────

test("직원 — 공개 하위 · 손자 · 증손을 모두 섞는다", async () => {
  const got = await ids({ userId: "u-other", internTaskIds: null })
  assert.deepEqual(got, ["A", "A1", "A11", "R", "X"])
})

test("「참여자만」 하위 업무도 참여자(지시자 · 담당자)에게는 섞는다", async () => {
  assert.ok((await ids({ userId: "u-me", internTaskIds: null })).includes("P"))
  const boss = await ids({ userId: "u-boss", internTaskIds: null })
  assert.ok(boss.includes("M") && boss.includes("M1") && boss.includes("P"), "u-boss 는 모든 업무의 지시자")
})

test("하위가 없으면 자기 자신 하나 — 지금 결과와 같다", async () => {
  const got = await collectThreadTasks("R", { userId: "u-other", internTaskIds: null }, fakeDb([]).children)
  assert.deepEqual(got.ids, ["R"])
  assert.equal(got.children.size, 0)
})

test("단계마다 한 번에 묻는다 — 하위 id 를 모아 IN 으로", async () => {
  const db = fakeDb(TREE)
  await collectThreadTasks("R", { userId: "u-boss", internTaskIds: null }, db.children)
  // R → (A, M, P, X) → (A1, M1) → (A11) → 빈 단계
  assert.deepEqual(db.calls.map((c) => c.sort()), [["R"], ["A", "M", "P", "X"], ["A1", "M1"], ["A11"]])
})

test("고리가 남아 있는 자료에서도 멈춘다", async () => {
  const loop = [row("A", "R"), row("B", "A"), { ...row("R", "B") }]
  const got = await ids({ userId: "u-other", internTaskIds: null }, loop)
  assert.deepEqual(got, ["A", "B", "R"])
})

// ─── 글 질의 · 표시 ─────────────────────────────────

test("질의 — 하위가 없으면 taskId 하나(지금과 같은 where), 있으면 taskId IN", () => {
  assert.deepEqual(threadTaskWhere(["R"]), { taskId: "R" })
  assert.deepEqual(threadTaskWhere(["R", "A"]), { taskId: { in: ["R", "A"] } })
})

test("표시 — 하위 업무 글에만 어느 업무인지(이름 · 슬러그) 붙이고, 자기 글은 그대로", async () => {
  const scope = await collectThreadTasks("R", { userId: "u-other", internTaskIds: null }, fakeDb(TREE).children)
  const out = tagThreadMessages([{ id: "1", taskId: "R" }, { id: "2", taskId: "A1" }, { id: "3", taskId: null }], scope.children)
  assert.equal(out[0].thread, null)
  assert.deepEqual(out[1].thread, { id: "A1", name: "업무 A1", slug: "t-a1" })
  assert.equal(out[2].thread, null)
})

// ─── 세 화면이 같은 규칙을 쓴다 ──────────────────────

const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8")

test("업무 상세 · 업무방(전체 화면 · 패널) · 글 API 가 같은 모음(threadTaskScope)을 쓴다", () => {
  for (const p of ["app/(main)/tasks/[taskId]/page.tsx", "lib/chat-task-room.ts", "app/api/chat/messages/route.ts"]) {
    assert.match(src(p), /threadTaskScope\(/, p)
  }
})

test("안 읽은 수 · 검색 · AI 재구성은 각 업무 기준 그대로 — 하위 모음을 쓰지 않는다", () => {
  for (const p of ["app/api/chat/search/route.ts", "lib/chat-post.ts", "lib/chat-list.ts"]) {
    assert.doesNotMatch(src(p), /threadTaskScope|task-thread-scope/, p)
  }
})
