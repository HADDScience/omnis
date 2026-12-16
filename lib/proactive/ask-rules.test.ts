import { test } from "node:test"
import assert from "node:assert/strict"
import { askerOrder, askPerDay, choiceOf, classifyBriefing, classifyKey, isCeoTitle, pickAsker, pickCandidates, pieceKey, seededShuffle } from "./ask-rules"
import { NEW_PREF } from "./rules"

test("조각 id — gold-120 과 같은 꼴", () => {
  assert.equal(pieceKey("m1", { from: "body", start: 0, end: 48 }), "m1#b0-48")
  assert.equal(pieceKey("m1", { from: "media", start: null, end: null, fileId: "f9" }), "m1#ff9")
  assert.equal(pieceKey("m1", { from: "media", start: null, end: null, mediaIndex: 1 }), "m1#m1")
  assert.equal(classifyKey("m1#b0-4", "u"), "classify:m1#b0-4:u")
})

test("물을 사람 — 질문 · 요청을 받은 사람 → 부른 사람 → 담당자 → 글쓴이, 겹치면 앞 자리", () => {
  const order = askerOrder({ authorId: "a", act: "질문", asked: ["ceo", "b"], mentioned: [], assignees: ["b", "c"] })
  assert.deepEqual(order, [
    { userId: "ceo", why: "question" },
    { userId: "b", why: "question" },
    { userId: "c", why: "assignee" },
    { userId: "a", why: "author" },
  ])
  // 대표님은 건너뛰고 다음 사람
  assert.deepEqual(pickAsker(order, (u) => u !== "ceo"), { userId: "b", why: "question" })
  // 받는 사람이 글쓴이뿐이면 글쓴이에게
  assert.deepEqual(pickAsker(order, (u) => u === "a"), { userId: "a", why: "author" })
  assert.equal(pickAsker(order, () => false), null)
})

test("물을 사람 — 요청 · 부르기 · 내가 담당인 내 글", () => {
  assert.equal(askerOrder({ authorId: "a", act: "요청", asked: ["b"], mentioned: [], assignees: [] })[0].why, "request")
  assert.equal(askerOrder({ authorId: "a", act: "보고", asked: [], mentioned: ["b"], assignees: [] })[0].why, "mention")
  assert.deepEqual(askerOrder({ authorId: "a", act: "보고", asked: [], mentioned: [], assignees: ["a"] }), [{ userId: "a", why: "author" }])
})

test("대표님 — 직함에 대표 · CEO", () => {
  assert.equal(isCeoTitle("대표", null), true)
  assert.equal(isCeoTitle(null, "CEO / 대표이사"), true)
  assert.equal(isCeoTitle("상무", "팀장"), false)
})

test("하루 건수 — 5에서 무시마다 1 씩, 3 아래로는 안 내려간다", () => {
  assert.equal(askPerDay(NEW_PREF), 5)
  assert.equal(askPerDay({ ...NEW_PREF, ignoredStreak: 1 }), 4)
  assert.equal(askPerDay({ ...NEW_PREF, ignoredStreak: 2 }), 3)
  assert.equal(askPerDay({ ...NEW_PREF, ignoredStreak: 9 }), 3)
})

test("후보 — AI 가 고른 것은 꼭 넣고 5개까지, 3개 안 되면 묻지 않는다", () => {
  const ok = (id: string) => id !== "x"
  assert.deepEqual(pickCandidates(["a", "b", "c", "d", "e", "f"], "f", ok), ["f", "a", "b", "c", "d"])
  assert.deepEqual(pickCandidates(["a", "x", "b", "c"], null, ok), ["a", "b", "c"])
  assert.equal(pickCandidates(["a", "x", "b"], null, ok), null)
})

test("섞기 — 같은 씨앗은 같은 차례, 원소는 그대로", () => {
  const a = seededShuffle(["1", "2", "3", "4", "5"], "m#b0-4")
  assert.deepEqual(a, seededShuffle(["1", "2", "3", "4", "5"], "m#b0-4"))
  assert.deepEqual([...a].sort(), ["1", "2", "3", "4", "5"])
  // 씨앗이 다르면 차례가 다른 경우가 있다(순위가 늘 맨 앞에 오지 않는다)
  const firsts = new Set(Array.from({ length: 20 }, (_, i) => seededShuffle(["1", "2", "3", "4", "5"], `k${i}`)[0]))
  assert.ok(firsts.size > 1)
})

test("브리핑 한 줄 · 답 → 사람 정답", () => {
  assert.equal(classifyBriefing(4, ["전사방", "전사방"]), "전사방 글 네 건, 어느 일 얘기인지 골라 주세요.")
  assert.equal(classifyBriefing(2, ["전사방", "연구방"]), "글 두 건, 어느 일 얘기인지 골라 주세요.")
  assert.deepEqual(choiceOf("c3"), { choice: "task", cand: 2 })
  assert.deepEqual(choiceOf("new_task"), { choice: "new", cand: null })
  assert.deepEqual(choiceOf("later"), { choice: "later", cand: null })
  assert.equal(choiceOf("yes"), null)
})
