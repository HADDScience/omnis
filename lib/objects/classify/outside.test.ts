// 분류 원천 밖 글 수(C0). 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { countByKind, lastUntil, outsideTitle, totalOf } from "./outside"
import { runTitle } from "./store"

test("방 종류별 셈 — 방마다 센 것을 종류별로 더하고, 많은 순 · 0 은 뺀다", () => {
  const c = countByKind([
    { kind: "OMNIS_DM", n: 30 }, { kind: "DM", n: 2 }, { kind: "OMNIS_DM", n: 19 }, { kind: "GROUP", n: 0 },
  ])
  assert.deepEqual(Object.entries(c), [["OMNIS_DM", 49], ["DM", 2]])
  assert.equal(totalOf(c), 51)
  assert.deepEqual(countByKind([]), {})
})

test("지난 실행의 끝 — 가장 늦은 until, 모양이 다른 기록은 건너뛴다", () => {
  assert.equal(lastUntil([{ until: "2026-12-02T19:00:00.000Z" }, { until: "2026-12-03T19:00:00.000Z" }, null, { until: 3 }, {}])?.toISOString(), "2026-12-03T19:00:00.000Z")
  assert.equal(lastUntil([]), null)
  assert.equal(lastUntil([null, { until: "아님" }]), null)
})

test("제목 한 마디 — 지난 실행 뒤 새 글만, 방 이름은 사람이 읽는 말로", () => {
  const s = { window: { OMNIS_DM: 112, DM: 13 }, fresh: { OMNIS_DM: 49, DM: 2 }, prevUntil: "2026-12-02T19:00:00.000Z" }
  assert.equal(outsideTitle(s), " · 원천 밖 새 글 51(옴니스 1:1 49 · 1:1 2)")
  assert.equal(outsideTitle({ window: { GROUP: 3 }, fresh: {}, prevUntil: null }), " · 원천 밖 새 글 0")
  assert.equal(outsideTitle({ window: {}, fresh: { NEW_KIND: 1 }, prevUntil: null }), " · 원천 밖 새 글 1(NEW_KIND 1)")
})

test("실행 기록 제목 — 앞부분은 그대로, 원천 밖 글 수가 없으면 예전과 같다", () => {
  const res = { mode: "dry" as const, messages: 229, pickCandidates: 0, costKrw: { pick: 0, fill: 0, total: 0 } }
  const old = "분류 dry · 글 229 → 후보 0 → 제안했을 것 0 · 0.0원"
  assert.equal(runTitle(res, 0), old)
  assert.equal(runTitle(res, 0, { window: { OMNIS_DM: 49 }, fresh: { OMNIS_DM: 49 }, prevUntil: null }), `${old} · 원천 밖 새 글 49(옴니스 1:1 49)`)
  assert.equal(runTitle({ ...res, mode: "on" }, 2).startsWith("분류 on · 글 229 → 후보 0 → 제안 2 ·"), true)
})
