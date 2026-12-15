// 글마다 처리의 카톡 원천 · 0건 감시 — 순수 규칙. 실행: pnpm test:unit. DB 를 쓰는 길은 tests/feature/collect-kakao.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { collectKakaoRunId, collectMailRunId, collectRunId } from "./ids"
import { isKakaoImport, kakaoCompare, kakaoMode, kakaoPick, kakaoSince, KAKAO_START, pruneSkipped, retryLater } from "./kakao-rules"
import { sourceOfRunId, watchAlert } from "./watch-rules"

test("스위치 — dry 만 켜짐, on 은 없다(반영은 나중에 정한다)", () => {
  assert.equal(kakaoMode("dry"), "dry")
  assert.equal(kakaoMode(" DRY "), "dry")
  assert.equal(kakaoMode("on"), "off")
  assert.equal(kakaoMode(undefined), "off")
})

test("이식 글 · 기록 id — 채팅 · 메일 · 카톡을 나눠 센다", () => {
  assert.equal(isKakaoImport("kakao:abc"), true)
  assert.equal(isKakaoImport("kakao-session:x"), false)
  assert.equal(isKakaoImport(null), false)
  assert.equal(sourceOfRunId(collectRunId("m1")), "chat")
  assert.equal(sourceOfRunId(collectMailRunId("m1")), "mail")
  assert.equal(sourceOfRunId(collectKakaoRunId("m1")), "kakao")
  assert.equal(sourceOfRunId("collect.kakao.lock"), null)
})

test("기간 — 시작한 날(12/15) 앞은 보지 않고, 그 뒤엔 3일", () => {
  assert.equal(kakaoSince(new Date("2026-12-15T10:00:00+09:00")).getTime(), KAKAO_START.getTime())
  assert.equal(kakaoSince(new Date("2026-12-20T00:00:00+09:00")).toISOString(), new Date("2026-12-17T00:00:00+09:00").toISOString())
})

test("고르기 — 기록 · 건너뛴 기억이 없는 글을 글 시각 순서대로", () => {
  const at = (h: number) => new Date(`2026-12-15T${String(h).padStart(2, "0")}:00:00+09:00`)
  const rows = [
    { id: "c", createdAt: at(11) },
    { id: "a", createdAt: at(9) },
    { id: "done", createdAt: at(8) },
    { id: "short", createdAt: at(10) },
    { id: "b", createdAt: at(10) },
  ]
  const picked = kakaoPick(rows, { done: new Set(["done"]), skipped: { short: { why: "짧은 글", at: at(10).toISOString() } } }).map((r) => r.id)
  assert.deepEqual(picked, ["a", "b", "c"])
})

test("건너뛴 기억 — 기간 밖은 버리고, 상한 · 예산 · 잠금은 기억하지 않는다(다음 차례에 다시)", () => {
  const since = new Date("2026-12-15T00:00:00Z")
  assert.deepEqual(Object.keys(pruneSkipped({ old: { why: "x", at: "2026-12-14T23:00:00Z" }, keep: { why: "x", at: "2026-12-15T01:00:00Z" } }, since)), ["keep"])
  assert.equal(retryLater("시스템 상한"), true)
  assert.equal(retryLater("회사 월 예산 초과"), true)
  assert.equal(retryLater("이미 처리함"), true)
  assert.equal(retryLater("짧은 글"), false)
  assert.equal(retryLater("원천 밖"), false)
})

test("비교 칸 — 이식 업무 id 와 수집 판정을 id · 건수로만, 글 · 제목 · 인용 없음", () => {
  const c = kakaoCompare("task-1", {
    pickCandidates: 1,
    outcomes: { would_link: 1 },
    samples: [{ outcome: "would_link", typeKey: "record", title: "비밀 제목", reason: "비밀 까닭", confidence: 0.9, quotes: ["원문"], messageIds: ["m1"], droppedFields: [] }],
    links: [{ typeKey: "record", target: { kind: "record", id: "r1" }, title: "비밀 제목", evidence: [] }],
    updates: [],
  })
  assert.deepEqual(c, { importTaskId: "task-1", taskGiven: true, collectTaskId: null, candidates: 1, outcomes: { would_link: 1 }, types: ["record"], targets: [{ kind: "record", id: "r1", rel: "link" }] })
  assert.ok(!/비밀|원문/.test(JSON.stringify(c)))
})

test("감시 — 켜진 원천 중 0건이 된 것만, 이어지는 0건은 다시 알리지 않는다", () => {
  assert.deepEqual(watchAlert({ chat: 0, mail: 3 }, ["chat", "mail", "kakao"], []), { zero: ["chat", "kakao"], alert: ["chat", "kakao"] })
  assert.deepEqual(watchAlert({ kakao: 2 }, ["chat", "kakao"], ["chat", "kakao"]), { zero: ["chat"], alert: [] })
  assert.deepEqual(watchAlert({}, ["chat"], []), { zero: ["chat"], alert: ["chat"] })
  assert.deepEqual(watchAlert({ chat: 1 }, ["chat"], ["chat"]), { zero: [], alert: [] })
})
