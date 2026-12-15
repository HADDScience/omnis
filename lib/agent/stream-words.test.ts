/** 흐르는 답의 단어 나누기 · 프레임 묶음. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { createFrameBatcher, splitWords } from "./stream-words"

test("공백 덩어리와 단어 덩어리를 번갈아 자른다 — 이어 붙이면 원문 그대로", () => {
  const parts = splitWords("옴니스가  답을\n쓰는 중")
  assert.deepEqual(parts.map((p) => p.text), ["옴니스가", "  ", "답을", "\n", "쓰는", " ", "중"])
  assert.equal(parts.map((p) => p.text).join(""), "옴니스가  답을\n쓰는 중")
  assert.deepEqual(parts.map((p) => p.word), [true, false, true, false, true, false, true])
})

test("글이 늘어도 앞 단어의 자리는 그대로 — 마지막 단어만 길어지거나 새 단어가 붙는다", () => {
  const before = splitWords("오늘 회의는 세")
  const after = splitWords("오늘 회의는 세시에")
  assert.deepEqual(after.slice(0, before.length - 1), before.slice(0, -1))
  assert.equal(after[before.length - 1].text, "세시에")
})

test("빈 글 · 앞뒤 공백", () => {
  assert.deepEqual(splitWords(""), [])
  assert.deepEqual(splitWords(" 끝 ").map((p) => p.word), [false, true, false])
})

test("한 프레임에 여러 번 불러도 한 번만 그린다 · now 는 바로 그린다", async () => {
  const g = globalThis as unknown as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown }
  const queue: (() => void)[] = []
  g.requestAnimationFrame = (cb: () => void) => queue.push(cb)
  g.cancelAnimationFrame = () => {}
  let n = 0
  const b = createFrameBatcher(() => n++, 1000)
  b.schedule()
  b.schedule()
  b.schedule()
  assert.equal(n, 0)
  queue.shift()!()
  assert.equal(n, 1)
  b.schedule()
  b.now()
  assert.equal(n, 2)
  b.cancel()
})

test("프레임이 멈춰도(가린 탭) 늦어도 maxWaitMs 안에 그린다", async () => {
  const g = globalThis as unknown as { requestAnimationFrame?: unknown; cancelAnimationFrame?: unknown }
  g.requestAnimationFrame = () => 1
  g.cancelAnimationFrame = () => {}
  let n = 0
  const b = createFrameBatcher(() => n++, 20)
  b.schedule()
  await new Promise((r) => setTimeout(r, 40))
  assert.equal(n, 1)
})
