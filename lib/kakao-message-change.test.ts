/** 이식이 이미 넣은 글을 고칠 때 changedAt 을 남기는가 — 열려 있는 화면이 폴링(changes=1)으로 다시 받아 가는 값. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { changedSince } from "./chat-cursor"
import { changedNow, linkToTask, markAttached, unlinkFromTask, type MessageWriter } from "../import-tools/message-change"

type Call = { op: "update" | "updateMany"; where: Record<string, unknown>; data: Record<string, unknown> }

function fakeDb() {
  const calls: Call[] = []
  const db: MessageWriter = {
    chatMessage: {
      async update(args) { calls.push({ op: "update", ...args }); return {} },
      async updateMany(args) { calls.push({ op: "updateMany", ...args }); return { count: 1 } },
    },
  }
  return { db, calls }
}

const NOW = new Date("2026-12-28T04:59:55Z")

test("사진을 붙인 글 — 자리표시를 빼고 changedAt 을 남긴다", async () => {
  const { db, calls } = fakeDb()
  const stripped = await markAttached(db, ["m1"], new Map([["m1", "Photo"]]), NOW)
  assert.equal(stripped, 1)
  assert.deepEqual(calls, [{ op: "update", where: { id: "m1" }, data: { content: "", changedAt: NOW } }])
})

test("자리표시가 없는 글에 붙여도 changedAt 은 남긴다 — 첨부가 늘어난 것도 바뀐 것이다", async () => {
  const { db, calls } = fakeDb()
  const stripped = await markAttached(db, ["m2"], new Map([["m2", "보내드립니다"]]), NOW)
  assert.equal(stripped, 0)
  assert.deepEqual(calls, [{ op: "update", where: { id: "m2" }, data: { changedAt: NOW } }])
})

test("업무에 잇기 · 떼기 — taskId 와 함께 changedAt", async () => {
  const { db, calls } = fakeDb()
  await linkToTask(db, ["kakao:a", "kakao:b"], "task-1", NOW)
  await unlinkFromTask(db, ["m3"], "task-1", NOW)
  assert.deepEqual(calls, [
    { op: "updateMany", where: { sourceId: { in: ["kakao:a", "kakao:b"] }, taskId: null }, data: { taskId: "task-1", changedAt: NOW } },
    { op: "updateMany", where: { id: { in: ["m3"] }, taskId: "task-1" }, data: { taskId: null, changedAt: NOW } },
  ])
})

test("남긴 값이 앱 폴링의 changedSince 범위에 든다 — 앱과 같은 지금 시각", () => {
  const before = new Date()
  const { changedAt } = changedNow()
  const since = changedSince(before).changedAt.gt
  assert.ok(changedAt.getTime() > since.getTime())
})

test("이식 단계가 글을 고치는 곳은 모두 changedAt 을 남긴다", () => {
  const dir = "import-tools"
  const files = [...readdirSync(join(dir, "steps")).map((f) => `steps/${f}`), ...readdirSync(dir)]
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    // 방을 옮기는 일회성 도구 — 옛 방 화면은 changedAt 이 있어도 그 글을 다시 받지 않는다(roomId 로 거른다)
    .filter((f) => f !== "split-intern-room.ts" && f !== "message-change.ts")
  const missing: string[] = []
  for (const f of files) {
    const src = readFileSync(join(dir, f), "utf8")
    for (const m of src.matchAll(/chatMessage\.(update|updateMany|upsert)\(([^\n]*)/g)) {
      if (!/changedAt|changedNow\(/.test(m[2])) missing.push(`${f}: ${m[0].slice(0, 80)}`)
    }
  }
  assert.deepEqual(missing, [])
})
