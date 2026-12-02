// 옴니스 방 / 명령 고르기. 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { matchCommands, moveActive, OMNIS_COMMANDS } from "./omnis-commands"

const keys = (v: string, available?: Set<(typeof OMNIS_COMMANDS)[number]["key"]>) => matchCommands(v, available)?.map((c) => c.key) ?? null

test("「/」 만 치면 전부, 뒤에 쓴 말로 거른다 — 키 앞부분 · 이름", () => {
  assert.deepEqual(keys("/"), ["model", "mode", "usage", "feedback", "bug", "new", "delete"])
  assert.deepEqual(keys("/mo"), ["model", "mode"])
  assert.deepEqual(keys("/MOD"), ["model", "mode"])
  assert.deepEqual(keys("/사용량"), ["model", "usage"])
  assert.deepEqual(keys("/zzz"), [])
})

test("「/」 로 시작하지 않거나 빈칸 · 줄바꿈이 들어가면 열지 않는다 — 옴니스에게 보내는 글이다", () => {
  assert.equal(keys(""), null)
  assert.equal(keys("모델 /model"), null)
  assert.equal(keys("/model 알려줘"), null)
  assert.equal(keys("/model\n"), null)
})

test("쓸 수 없는 명령은 빠진다(새 대화에는 /delete 가 없다)", () => {
  const avail = new Set(OMNIS_COMMANDS.map((c) => c.key).filter((k) => k !== "delete"))
  assert.deepEqual(keys("/de", avail), [])
  assert.ok(!keys("/", avail)!.includes("delete"))
})

test("설명은 기능 이름 — 안내 문장(「~하세요」 「~합니다」)이 아니다", () => {
  for (const c of OMNIS_COMMANDS) assert.doesNotMatch(c.label, /(세요|니다|하기 위해|눌러)/, c.key)
})

test("화살표는 끝에서 처음으로 돈다", () => {
  assert.equal(moveActive(0, -1, 3), 2)
  assert.equal(moveActive(2, 1, 3), 0)
  assert.equal(moveActive(0, 1, 0), 0)
})
