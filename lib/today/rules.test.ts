import { test } from "node:test"
import assert from "node:assert/strict"
import {
  askerOrder,
  bundlePieces,
  counterparts,
  isCeoTitle,
  itemKey,
  mergeCandidates,
  pickCandidates,
  pickFact,
  pieceKey,
  pushText,
  reviewQuota,
  seededShuffle,
  seoulDate,
  sortItems,
  taskChip,
  threadItems,
  urgency,
  type ThreadMessage,
} from "./rules"

const at = (s: string) => new Date(`${s}+09:00`)

test("조각 id — gold-120 과 같은 꼴", () => {
  assert.equal(pieceKey("m1", { from: "body", start: 0, end: 48 }), "m1#b0-48")
  assert.equal(
    pieceKey("m1", { from: "media", start: null, end: null, fileId: "f9" }),
    "m1#ff9"
  )
  assert.equal(
    pieceKey("m1", { from: "media", start: null, end: null, mediaIndex: 1 }),
    "m1#m1"
  )
})

test("서울 날짜 — 자정 넘은 UTC 저녁은 다음 날", () => {
  assert.equal(seoulDate(new Date("2026-12-16T23:30:00Z")), "2026-12-17")
  assert.equal(seoulDate(new Date("2026-12-16T14:59:00Z")), "2026-12-16")
})

test("물을 사람 — 질문 받은 사람 → 부른 사람 → 담당자 → 글쓴이", () => {
  const order = askerOrder({
    authorId: "a",
    act: "질문",
    asked: ["ceo", "b"],
    mentioned: [],
    assignees: ["b", "c"],
  })
  assert.deepEqual(order, [
    { userId: "ceo", why: "question" },
    { userId: "b", why: "question" },
    { userId: "c", why: "assignee" },
    { userId: "a", why: "author" },
  ])
  assert.equal(
    askerOrder({
      authorId: "a",
      act: "보고",
      asked: [],
      mentioned: ["b"],
      assignees: [],
    })[0].why,
    "mention"
  )
  assert.ok(isCeoTitle("대표이사"))
  assert.ok(!isCeoTitle("팀장", null))
})

test("대화 확인 건수 — 답했으면 5, 하나도 안 답했으면 하루 1씩 줄여 3까지", () => {
  assert.equal(reviewQuota(null), 5)
  assert.equal(reviewQuota({ quota: 5, shown: 5, answered: 1 }), 5)
  assert.equal(reviewQuota({ quota: 5, shown: 5, answered: 0 }), 4)
  assert.equal(reviewQuota({ quota: 4, shown: 4, answered: 0 }), 3)
  assert.equal(reviewQuota({ quota: 3, shown: 3, answered: 0 }), 3)
  // 어제 보인 카드가 없으면 무시가 아니다
  assert.equal(reviewQuota({ quota: 3, shown: 0, answered: 0 }), 5)
})

test("후보 — 3개 안 되면 묻지 않고, 묶음은 자리 점수로 모아 5개", () => {
  assert.deepEqual(
    pickCandidates(["a", "b", "c", "d", "e", "f"], "x", () => true),
    ["x", "a", "b", "c", "d"]
  )
  assert.equal(
    pickCandidates(["a", "b"], null, () => true),
    null
  )
  assert.deepEqual(
    mergeCandidates([
      ["a", "b", "c"],
      ["b", "d", "e"],
    ]),
    ["b", "a", "d", "c", "e"]
  )
  const s = seededShuffle(["a", "b", "c", "d"], "rv_1")
  assert.deepEqual(seededShuffle(["a", "b", "c", "d"], "rv_1"), s)
  assert.deepEqual([...s].sort(), ["a", "b", "c", "d"])
})

test("묶음 — 같은 글 조각은 하나로, 같은 사람 · 방 · 날 · 3시간 안은 묶고 글 3개까지", () => {
  const p = (
    key: string,
    messageId: string,
    t: string,
    o: Partial<{ userId: string; roomId: string; authorId: string }> = {}
  ) => ({
    key,
    messageId,
    at: at(t),
    userId: o.userId ?? "me",
    roomId: o.roomId ?? "r",
    authorId: o.authorId ?? "a",
  })
  const groups = bundlePieces([
    p("m1#b0-5", "m1", "2026-12-04T10:28:00"),
    p("m1#b6-20", "m1", "2026-12-04T10:28:00"),
    p("m2#b0-9", "m2", "2026-12-04T12:30:00"),
    p("m3#b0-9", "m3", "2026-12-04T14:00:00"),
    p("m4#b0-9", "m4", "2026-12-04T14:10:00", { authorId: "b" }),
    p("m5#b0-9", "m5", "2026-12-05T09:00:00"),
  ])
  const keys = groups.map((g) => g.map((x) => x.key))
  // 최근 묶음부터
  assert.deepEqual(keys, [
    ["m5#b0-9"],
    ["m4#b0-9"],
    ["m1#b0-5", "m1#b6-20", "m2#b0-9", "m3#b0-9"],
  ])
  // 글 3개 넘으면 새 묶음
  const many = bundlePieces(
    ["1", "2", "3", "4"].map((n) =>
      p(`m${n}#b0-1`, `m${n}`, `2026-12-04T10:0${n}:00`)
    )
  )
  assert.deepEqual(
    many.map((g) => g.length),
    [1, 3]
  )
})

test("사실 한 줄 — 받는 사람과 주고받은 사람의 글만, 묶음 전 같은 날 가장 늦은 것", () => {
  const m = (id: string, authorId: string, t: string) => ({
    id,
    authorId,
    at: at(t),
  })
  const day = [
    m("x1", "노혜린", "2026-12-04T09:44:00"),
    m("x2", "노혜린", "2026-12-04T10:07:00"),
    m("h1", "허채정", "2026-12-04T14:14:00"),
    m("me1", "me", "2026-12-04T14:15:00"),
    m("h2", "허채정", "2026-12-04T14:15:30"),
    m("me2", "me", "2026-12-04T14:30:00"),
  ]
  // 허채정 → me(1분) 는 주고받음, 노혜린은 아님. me2 앞 가장 늦은 허채정 글은 h2
  assert.equal(
    pickFact(day, "me", new Set(["me2"]), at("2026-12-04T14:30:00"))?.id,
    "h2"
  )
  // 묶음 앞에 주고받은 사람 글이 없으면 null
  assert.equal(
    pickFact(day, "me", new Set(["x2"]), at("2026-12-04T10:07:00")),
    null
  )
  // 받는 사람이 바뀌면(노혜린 기준) 노혜린 뒤 10분 안에 쓴 사람이 없으므로 null
  assert.equal(
    pickFact(day, "노혜린", new Set(["x2"]), at("2026-12-04T10:07:00")),
    null
  )
})

const msg = (
  id: string,
  authorId: string,
  t: string,
  text: string,
  act: ThreadMessage["act"],
  to: string[] = []
): ThreadMessage => ({ id, authorId, at: at(t), text, act, to })

test("오늘 할 일 — 답할 것 · 정할 것 · 답 기다리는 것 · 하기로 한 것", () => {
  const task = { assignees: ["me"], instructorId: "ceo" }
  const now = at("2026-12-16T08:30:00")
  const thread = [
    msg(
      "p1",
      "me",
      "2026-12-09T18:59:00",
      "기사는 내일 바로 추가하겠습니다",
      "보고",
      ["ceo"]
    ),
    msg(
      "w1",
      "me",
      "2026-12-12T14:15:00",
      "견적 받는 곳이 하드사이언스로 해도 되는지 궁금합니다?",
      "질문",
      ["other"]
    ),
    msg(
      "q1",
      "ceo",
      "2026-12-15T15:44:00",
      "이것 400으로 2건으로 해야지요? 어떤 항목으로 할까요",
      "질문",
      ["me"]
    ),
    msg("q2", "other2", "2026-12-15T16:00:00", "자료 보내 주세요", "요청", [
      "me",
    ]),
  ]
  const items = threadItems(thread, "me", task, now)
  assert.deepEqual(
    items.map((i) => [i.kind, i.messageId, i.toId]),
    [
      ["promise", "p1", "ceo"],
      ["wait", "w1", "other"],
      ["decide", "q1", "me"],
      ["answer", "q2", "me"],
    ]
  )
  // 기다리는 상대가 답이 아닌 글을 썼다 — 엄격하면 닫고, 넓게(모델이 가림) 보면 남긴다
  const talked = [
    msg("w2", "me", "2026-12-07T14:15:00", "어느 업체로 할까요?", "질문", [
      "ceo",
    ]),
    msg("c1", "ceo", "2026-12-07T15:00:00", "내일 전화미팅 합시다", "보고"),
  ]
  assert.deepEqual(threadItems(talked, "me", task, now), [])
  assert.deepEqual(
    threadItems(talked, "me", task, now, { wide: true }).map(
      (i) => i.messageId
    ),
    ["w2"]
  )
  // 그 뒤 내가 글을 쓰면 답할 것은 닫히고, 상대가 쓰면 기다리는 것도 닫힌다
  const closed = threadItems(
    [
      ...thread,
      msg("r1", "other", "2026-12-15T19:00:00", "네", "보고"),
      msg("r2", "me", "2026-12-15T19:10:00", "추가 완료했습니다", "완료"),
    ],
    "me",
    task,
    now
  )
  assert.deepEqual(closed, [])
  // 하기로 한 말은 7일이 지나면 뺀다
  assert.deepEqual(
    threadItems(
      [msg("p0", "me", "2026-12-01T10:00:00", "보내겠습니다", "보고")],
      "me",
      task,
      now
    ),
    []
  )
})

test("받는 사람이 없으면 업무의 상대 — 담당 ↔ 지시", () => {
  assert.deepEqual(
    counterparts("me", { assignees: ["me"], instructorId: "ceo" }),
    ["ceo"]
  )
  assert.deepEqual(
    counterparts("ceo", { assignees: ["me", "b"], instructorId: "ceo" }),
    ["me", "b"]
  )
  assert.deepEqual(
    counterparts("x", { assignees: ["me"], instructorId: "ceo" }),
    ["me", "ceo"]
  )
  // 지시자의 받는 사람 없는 질문은 담당(me)에게 간 것
  const items = threadItems(
    [msg("q", "ceo", "2026-12-15T10:00:00", "언제 되나요?", "질문")],
    "me",
    { assignees: ["me"], instructorId: "ceo" },
    at("2026-12-16T08:30:00")
  )
  assert.equal(items[0]?.kind, "answer")
})

test("급한 순서 · 업무 안 차례 · 표식", () => {
  const now = at("2026-12-16T08:30:00")
  assert.equal(taskChip(at("2026-12-15T00:00:00"), null, now), "overdue")
  assert.equal(taskChip(at("2026-12-18T00:00:00"), null, now), "due_soon")
  assert.equal(
    taskChip(at("2026-12-30T00:00:00"), at("2026-12-15T15:44:00"), now),
    "new_reply"
  )
  assert.equal(taskChip(null, at("2026-12-10T15:44:00"), now), null)
  assert.equal(taskChip(at("2026-12-15T00:00:00"), null, now, true), "marked_done")
  const ask = urgency(
    { items: [{ kind: "answer", at: at("2026-12-15T10:00:00") }], chip: null },
    now
  )
  const wait = urgency(
    {
      items: [{ kind: "wait", at: at("2026-12-07T10:00:00") }],
      chip: "due_soon",
    },
    now
  )
  assert.ok(ask > wait)
  const sorted = sortItems([
    { kind: "wait" as const, at: at("2026-12-01T00:00:00") },
    { kind: "decide" as const, at: at("2026-12-10T00:00:00") },
    { kind: "answer" as const, at: at("2026-12-09T00:00:00") },
  ])
  assert.deepEqual(
    sorted.map((s) => s.kind),
    ["decide", "answer", "wait"]
  )
  assert.equal(itemKey("answer", "m1"), "answer:m1")
})

test("푸시 글 — 0건인 쪽은 빼고, 둘 다 0이면 보내지 않는다", () => {
  assert.equal(pushText(3, 4), "오늘 업무 3건 · 대화 확인 4건")
  assert.equal(pushText(0, 4), "대화 확인 4건")
  assert.equal(pushText(2, 0), "오늘 업무 2건")
  assert.equal(pushText(0, 0), null)
})
