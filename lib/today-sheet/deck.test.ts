import { test } from "node:test"
import assert from "node:assert/strict"
import {
  decideText, deckCards, dueLabel, emptyProgress, loosePieces, markSegments, offerReview, remaining, shortDay, shuffledCandidates, toListMessages, total, withRo,
} from "./deck"
import type { ReviewCard, TodayItem, TodaySheet } from "./types"

const P = (id: string) => ({ id, name: id })
const msg = (id: string, keys: string[]) => ({
  messageId: id,
  author: P("u"),
  at: "2026-12-04T01:28:00Z",
  full: `앞 ${keys.join(" ")} 뒤`,
  pieces: keys.map((k) => ({ key: `${id}#${k}`, start: null, end: null, text: k })),
})
const rc = (id: string, msgs: ReturnType<typeof msg>[]): ReviewCard => ({
  id,
  roomId: "r",
  roomName: "하드사이언스",
  messages: msgs,
  fact: null,
  candidates: ["a", "b", "c", "d"].map((t) => ({ taskId: t, title: t, assignees: [], lastAt: "2026-12-01T00:00:00Z", done: false })),
  why: "question",
})
const item = (id: string, kind: TodayItem["kind"]): TodayItem => ({
  id, kind, messageId: `m-${id}`, roomId: "r", author: P("a"), to: null, at: "", text: "?", label: null, options: null, multi: null, note: null,
})
const sheet: TodaySheet = {
  date: "2026-12-16",
  brief: [
    { id: "c1", taskId: "t1", title: "앵커", roomId: "r", due: null, lastAt: null, assignees: [], chip: null, items: [item("i1", "decide"), item("i2", "wait")] },
    { id: "c2", taskId: "t2", title: "검진", roomId: null, due: null, lastAt: null, assignees: [], chip: "overdue", items: [item("i3", "answer")] },
  ],
  review: [rc("g1", [msg("m10", ["가", "나"]), msg("m11", ["다"])]), rc("g2", [msg("m12", ["라"])])],
  done: { brief: false, review: false },
}

// 지키는 것: 덱 끝에는 늘 마무리 장이 하나 붙고, 장수 세기에서는 빠진다. 업무 카드 id 는 카드 id(taskId 아님)
test("덱 · 장수", () => {
  const p = emptyProgress()
  assert.deepEqual(deckCards(sheet, "brief", p).map((c) => c.id), ["c1", "c2", "fin-brief"])
  assert.equal(total(sheet, "brief", p), 2)
  assert.equal(remaining(sheet, "review", p), 2)
})

// 지키는 것: 업무 카드는 항목을 다 처리해야 끝난 것으로 센다 — 하나만 답하면 남는다. 나중에도 끝난 것
test("업무 카드 — 항목을 다 해야 끝", () => {
  const p = emptyProgress()
  p.answered.i1 = "x로 하겠습니다"
  assert.equal(remaining(sheet, "brief", p), 2)
  p.answered.i2 = "답 받음"
  assert.equal(remaining(sheet, "brief", p), 1)
  p.later.c2 = true
  assert.equal(remaining(sheet, "brief", p), 0)
})

// 지키는 것: 「글마다 달라요」는 묶음을 글마다 한 장으로 가르고, 그 장은 그 글의 조각 key 만 보낸다. 글이 하나인 카드는 가르지 않는다
test("묶음 가르기 — pieceKeys", () => {
  const p = emptyProgress()
  p.split.g1 = true
  p.split.g2 = true
  const cards = deckCards(sheet, "review", p)
  assert.deepEqual(cards.map((c) => c.id), ["g1:m10", "g1:m11", "g2", "fin-review"])
  const first = cards[0]
  assert.ok(first.type === "review")
  assert.deepEqual(first.pieceKeys, ["m10#가", "m10#나"])
  assert.ok(cards[2].type === "review" && cards[2].pieceKeys === undefined)
})

// 지키는 것: 이어서 묻기는 대화 확인이 남았고 아직 안 끝났을 때만
test("이어서 묻기", () => {
  const p = emptyProgress()
  assert.equal(offerReview(sheet, p, { review: false }), 2)
  assert.equal(offerReview(sheet, p, { review: true }), 0)
  p.picked.g1 = "a"
  p.picked.g2 = "b"
  assert.equal(offerReview(sheet, p, { review: false }), 0)
})

// 지키는 것: 위치가 있으면 위치로, 없으면 글에서 찾아 표시한다. 같은 말이 두 번이면 두 번째 조각은 두 번째 자리. 못 찾거나 범위 밖은 버린다
test("조각 표시", () => {
  const t = (text: string) => ({ start: null, end: null, text })
  assert.deepEqual(markSegments("가나 다라 가나", [t("가나"), t("가나"), t("없음")]), [
    { text: "가나", mark: true },
    { text: " 다라 ", mark: false },
    { text: "가나", mark: true },
  ])
  assert.deepEqual(markSegments("가나 다라", [{ start: 3, end: 5, text: "다라" }, { start: 4, end: 99, text: "x" }]), [
    { text: "가나 ", mark: false },
    { text: "다라", mark: true },
  ])
  assert.deepEqual(markSegments("전부", []), [{ text: "전부", mark: false }])
})

// 지키는 것: 첨부 조각(위치 없음 · 글에 없는 「📎 파일」)은 글 밖에 따로 보인다
test("글 밖 조각", () => {
  const m = { ...msg("m1", ["가"]), pieces: [{ key: "a", start: null, end: null, text: "가" }, { key: "f", start: null, end: null, text: "📎 견적.pdf" }] }
  assert.deepEqual(loosePieces(m).map((x) => x.key), ["f"])
})

// 지키는 것: 후보 순서는 서버 순서와 상관없이 카드마다 정해진다(다시 그려도 같다)
test("후보 섞기", () => {
  const c = sheet.review[0].candidates
  const a = shuffledCandidates("g1", c).map((x) => x.taskId)
  const b = shuffledCandidates("g1", [...c].reverse()).map((x) => x.taskId)
  assert.deepEqual(a, b)
  assert.deepEqual([...a].sort(), ["a", "b", "c", "d"])
})

// 지키는 것: 정할 것을 보낼 말의 조사 — 받침 · ㄹ 받침 · 한글 아닌 끝
test("으로 · 로", () => {
  assert.equal(withRo("DNA 분석"), "DNA 분석으로")
  assert.equal(withRo("오가노이드 배양"), "오가노이드 배양으로")
  assert.equal(withRo("다인병원"), "다인병원으로")
  assert.equal(withRo("서울"), "서울로")
  assert.equal(withRo("아주대 오후"), "아주대 오후로")
  assert.equal(withRo("12/22"), "12/22(으)로")
  assert.equal(decideText(["초록"]), "초록으로 하겠습니다")
})

test("날짜 표시", () => {
  const now = new Date(2026, 11, 16, 9)
  assert.equal(shortDay(new Date(2026, 11, 16, 1).toISOString(), now), "오늘")
  assert.equal(shortDay(new Date(2026, 11, 15, 23).toISOString(), now), "어제")
  assert.equal(shortDay(new Date(2026, 11, 3, 10).toISOString(), now), "12월 3일")
  assert.equal(dueLabel(new Date(2026, 11, 16, 23).toISOString(), now), "오늘 마감")
  assert.equal(dueLabel(new Date(2026, 11, 30).toISOString(), now), "마감 14일 남음")
  assert.equal(dueLabel(new Date(2026, 11, 14).toISOString(), now), "마감 2일 지남")
})

// 지키는 것: 대화 보기 글을 말풍선 모양으로 — 시각 · 본문 · 첨부 모양을 옮기고, 답장 인용은 같은 쪽에 있으면 붙이고 없으면 비운다
test("대화 모양 바꾸기", () => {
  const out = toListMessages([
    { id: "a", author: P("x"), at: "2026-12-16T00:00:00Z", text: "원글", files: [{ id: "f", name: "a.pdf", mime: null }], replyTo: null, replyPreview: null },
    { id: "b", author: P("y"), at: "2026-12-16T00:01:00Z", text: "답", files: [], replyTo: "a", replyPreview: null },
    { id: "c", author: P("y"), at: "2026-12-16T00:02:00Z", text: "멀리 답", files: [], replyTo: "zz", replyPreview: null },
  ])
  assert.equal(out[0].createdAt, "2026-12-16T00:00:00Z")
  assert.deepEqual(out[0].files, [{ id: "f", name: "a.pdf", path: "/api/files/f/raw", mimeType: "application/octet-stream", size: 0 }])
  assert.deepEqual(out[1].replyTo, { id: "a", authorName: "x", content: "원글" })
  assert.equal(out[2].replyTo, null)
})
