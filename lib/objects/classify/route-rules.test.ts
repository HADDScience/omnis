// 글 분류 새 흐름 — 규칙 · Jev 여러 문항 호출. 실행: pnpm test:unit — DB · 모델 없이
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  actOf, addressBook, askedTasks, bodyOf, mergeCandidates, addressees, classOf, kindAsk, mediaPieces, needsSplit, openQuestionFor, parsePick, parseSplit, pickAsk, routeMode, routeSplitOn,
  routeStateMode, routeTitle, seededOrder, dedupNew, nearest, pieceState, proposalDoc, retrieveQuery, stateLine, taskAction, taskText, ROUTE, type Person, type TaskCard,
} from "./route-rules"
import { gatewayJevMany, jevManyBody, JevError, JEV_MODEL, JEV_URL } from "../collect/jev"

test("스위치 — 모르는 값 · 빈 값은 끄는 쪽", () => {
  assert.equal(routeMode(undefined), "off")
  assert.equal(routeMode(" DRY "), "dry")
  assert.equal(routeMode("yes"), "off")
  assert.equal(routeSplitOn("on"), true)
  assert.equal(routeSplitOn("1"), false)
  assert.equal(routeStateMode("both"), "both")
  assert.equal(routeStateMode("on"), "off")
})

test("나눌지 — 짧은 한 문장은 나누지 않고, 긴 글 · 여러 문장 · 목록은 나눈다", () => {
  assert.equal(needsSplit("넵 확인했습니다"), false)
  assert.equal(needsSplit("내일 오전에 보내겠습니다"), false)
  assert.equal(needsSplit("견적서 보냈습니다. 그리고 내일 회의는 3시입니다."), true)
  assert.equal(needsSplit("- 견적\n- 샘플"), true)
  assert.equal(needsSplit("가".repeat(80)), true)
})

test("나누기 결과 — 원문 그대로면 위치로 바꾸고 덮음도 본다", () => {
  const text = "견적서 보냈습니다. 점심은 짜장면 어때요?"
  const s = parseSplit('["견적서 보냈습니다.", "점심은 짜장면 어때요?"]', text)
  assert.equal(s.verbatim, true)
  assert.equal(s.covers, true)
  assert.deepEqual(s.pieces.map((p) => text.slice(p.start!, p.end!)), ["견적서 보냈습니다.", "점심은 짜장면 어때요?"])
  // 코드 블록에 싸여 와도 받는다
  assert.equal(parseSplit('```json\n["견적서 보냈습니다."]\n```', text).verbatim, true)
  // 빠뜨린 글이 있으면 covers false(조각은 그대로 쓴다)
  const miss = parseSplit('["견적서 보냈습니다."]', text)
  assert.equal(miss.verbatim, true)
  assert.equal(miss.covers, false)
})

test("나누기 결과 — 고쳐 쓴 조각 · JSON 아님 · 빈 배열은 버리고 글 전체 한 조각", () => {
  const text = "견적서 보냈습니다. 점심은 짜장면 어때요?"
  for (const raw of ['["견적서를 보냈습니다."]', "견적서 보냈습니다", "[]", '[1, 2]', '["", "점심은"]']) {
    const s = parseSplit(raw, text)
    assert.equal(s.verbatim, false, raw)
    assert.deepEqual(s.pieces, [{ start: 0, end: text.length, text, from: "body" }], raw)
  }
})

test("같은 글귀가 두 번 — 앞 조각 뒤에서부터 찾는다", () => {
  const text = "네 알겠습니다. 네 알겠습니다."
  const s = parseSplit('["네 알겠습니다.", "네 알겠습니다."]', text)
  assert.deepEqual(s.pieces.map((p) => p.start), [0, 9])
})

test("첨부 설명은 위치 없는 조각 · 빈 설명은 뺀다", () => {
  assert.deepEqual(mediaPieces([{ text: " 견적서 PDF — 금액 1,200,000원 ", kind: "pdf" }, { text: " ", kind: "photo" }]), [{ start: null, end: null, text: "견적서 PDF — 금액 1,200,000원", from: "media", mediaKind: "pdf" }])
})

test("업무 · 지식 두 답 → 분류", () => {
  assert.equal(classOf("Y", "N"), "work")
  assert.equal(classOf("N", "Y"), "knowledge")
  assert.equal(classOf("Y", "Y"), "both")
  assert.equal(classOf("N", "N"), "chat")
  assert.equal(classOf(null, null), "chat")
})

const card = (id: string, name: string, recent: TaskCard["recent"] = []): TaskCard => ({ id, name, status: "IN_PROGRESS", instructor: "가", assignees: ["나"], recent })

test("업무 고르기 — 후보는 criteria 에 · N · X 는 맨 뒤 · 글 id 로 같은 순서", () => {
  const cards = [card("t1", "견적"), card("t2", "샘플"), card("t3", "특허")]
  const a = pickAsk(cards, "m1")
  const b = pickAsk(cards, "m1")
  assert.deepEqual(a.order, b.order)
  assert.deepEqual(Object.keys(a.ask.criteria), ["1", "2", "3", "N", "X"])
  assert.deepEqual([...a.order].sort(), ["t1", "t2", "t3"])
  assert.match(a.ask.criteria["1"], /^업무: /)
  // 섞기는 순열이다
  assert.deepEqual(seededOrder([1, 2, 3, 4, 5], "x").sort(), [1, 2, 3, 4, 5])
})

test("고른 값 해석 — 범위 밖 · 모르는 값은 null(아무것도 하지 않는다)", () => {
  const order = ["t1", "t2"]
  assert.deepEqual(parsePick("2", order), { kind: "task", taskId: "t2" })
  assert.deepEqual(parsePick("N", order), { kind: "new" })
  assert.deepEqual(parsePick("X", order), { kind: "none" })
  assert.equal(parsePick("3", order), null)
  assert.equal(parsePick("0", order), null)
  assert.equal(parsePick("1.5", order), null)
})

test("행동 — 문턱 이상만 연결, 아래는 묻기, 새 업무는 제안, 해석 실패는 아무것도", () => {
  assert.equal(taskAction({ kind: "task", taskId: "t" }, ROUTE.linkAt), "link")
  assert.equal(taskAction({ kind: "task", taskId: "t" }, 0.89), "ask")
  assert.equal(taskAction({ kind: "task", taskId: "t" }, null), "ask")
  assert.equal(taskAction({ kind: "new" }, 0.99), "propose_task")
  assert.equal(taskAction({ kind: "none" }, 0.99), "none")
  assert.equal(taskAction(null, 0.99), "none")
})

const people: Person[] = [
  { id: "ceo", name: "허채정", titles: ["대표"] },
  { id: "me", name: "정우창", titles: ["사원"] },
  { id: "k", name: "김아리", titles: ["팀장"] },
  { id: "n", name: "노혜린", titles: ["팀장", "과장"] },
]
const book = addressBook(people)

test("부르는 말 — 한 사람만 가진 직함 · 이름 두 자 + 님/씨 · 멘션. 여럿이 가진 직함과 바깥 사람은 아니다", () => {
  assert.deepEqual(addressees({ authorId: "me", content: "대표님, 한 가지 여쭤봅니다" }, book), ["ceo"])
  assert.deepEqual(addressees({ authorId: "ceo", content: "우창님 확인 부탁해요" }, book), ["me"])
  assert.deepEqual(addressees({ authorId: "ceo", content: "노과장님 이거 봐주세요" }, book), ["n"])
  assert.deepEqual(addressees({ authorId: "ceo", content: "x", mentions: ["k"] }, book), ["k"])
  // 팀장은 셋이 가진 직함이라 누구인지 모른다
  assert.deepEqual(addressees({ authorId: "ceo", content: "팀장님 확인 부탁해요" }, book), [])
  // 이름이 앞에 붙은 「OO대표님」 은 바깥 사람
  assert.deepEqual(addressees({ authorId: "me", content: "반영대표님께 보냈습니다" }, book), [])
  // 쓴 사람 자신은 뺀다
  assert.deepEqual(addressees({ authorId: "ceo", content: "대표님 일정" }, book), [])
})

test("글 종류 — 질문 · 요청 · 완료 · 보고", () => {
  assert.equal(actOf("이대로 진행하면 될까요?"), "질문")
  assert.equal(actOf("자료 보내주세요"), "요청")
  assert.equal(actOf("제출 완료했습니다"), "완료")
  assert.equal(actOf("오늘 오후에 미팅이 있습니다"), "보고")
})

const at = (s: string) => new Date(s)
const r = (authorId: string, author: string, content: string, when: string) => ({ authorId, author, content, at: at(when) })

test("상태 한 줄 — 한유림 건의 꼴: 질문 뒤 받는 사람이 이 업무에 안 썼으면 「답 없음」", () => {
  const recent = [r("me", "정우창", "대표님, 학생이 근무 조건을 알고 싶다고 해서 여쭤봅니다. 1. 맡을 업무 2. 기간", "2026-12-14T05:18:00Z")]
  const line = stateLine(recent, at("2026-12-15T01:46:00Z"), people, book)
  assert.equal(line, "12/14 정우창→허채정 질문, 답 없음 · 20시간 전")
  assert.equal(openQuestionFor("ceo", recent, at("2026-12-15T01:46:00Z"), book), true)
  // 다른 사람에게는 열린 질문이 아니다
  assert.equal(openQuestionFor("k", recent, at("2026-12-15T01:46:00Z"), book), false)
})

test("상태 한 줄 — 받는 사람이 답했으면 「답 옴」, 열린 질문 아님", () => {
  const recent = [r("me", "정우창", "대표님 이대로 진행할까요?", "2026-12-14T05:18:00Z"), r("ceo", "허채정", "네 그렇게 하세요", "2026-12-14T06:00:00Z")]
  assert.match(stateLine(recent, at("2026-12-14T08:00:00Z"), people, book)!, /답 옴/)
  assert.equal(openQuestionFor("ceo", recent, at("2026-12-14T08:00:00Z"), book), false)
})

test("열린 질문 — 7일이 지났거나 그 시점 뒤의 글은 보지 않는다", () => {
  const old = [r("me", "정우창", "대표님 이거 될까요?", "2026-12-01T05:00:00Z")]
  assert.equal(openQuestionFor("ceo", old, at("2026-12-15T05:00:00Z"), book), false)
  const future = [r("me", "정우창", "대표님 이거 될까요?", "2026-12-16T05:00:00Z")]
  assert.equal(openQuestionFor("ceo", future, at("2026-12-15T05:00:00Z"), book), false)
  assert.equal(stateLine(future, at("2026-12-15T05:00:00Z"), people, book), null)
})

const qm = (id: string, taskId: string | null, authorId: string, content: string, when: string) => ({ id, taskId, authorId, content, at: at(when) })

test("기다리는 질문 — 0ef23e5b 꼴: 전날 대표님께 한 질문은 답이 없으면 대표님 글의 후보에 들어간다, 최근 질문부터", () => {
  const qs = [
    qm("q1", "hanyurim", "me", "대표님, 학생이 근무 조건을 알고 싶다고 해서 여쭤봅니다", "2026-12-14T05:18:00Z"),
    qm("q2", "didimdol", "n", "대표님 회계 방문 언제가 괜찮으실까요?", "2026-12-15T01:30:00Z"),
    qm("q3", "other", "k", "회의록 올렸습니다", "2026-12-15T01:40:00Z"),
  ]
  const now = at("2026-12-15T01:46:00Z")
  assert.deepEqual(askedTasks("ceo", qs, [], now, book), ["didimdol", "hanyurim"])
  // 디딤돌에 대표님이 답했으면 한유림 건만 남는다 — 같은 업무에 썼거나 그 질문에 답장했으면 답으로 본다
  assert.deepEqual(askedTasks("ceo", qs, [{ taskId: "didimdol", replyToId: null, at: at("2026-12-15T01:45:00Z") }], now, book), ["hanyurim"])
  assert.deepEqual(askedTasks("ceo", qs, [{ taskId: null, replyToId: "q1", at: at("2026-12-14T06:00:00Z") }], now, book), ["didimdol"])
  // 답이 그 시점 뒤면 아직 답이 없는 것
  assert.deepEqual(askedTasks("ceo", qs, [{ taskId: "hanyurim", replyToId: null, at: at("2026-12-15T02:00:00Z") }], now, book), ["didimdol", "hanyurim"])
  // 부른 사람이 아니면 · 업무가 없는 질문 · 7일 지난 질문 · 자기 글은 뺀다
  assert.deepEqual(askedTasks("k", qs, [], now, book), [])
  assert.deepEqual(askedTasks("ceo", [qm("x", null, "me", "대표님 될까요?", "2026-12-15T01:00:00Z"), qm("y", "t", "me", "대표님 될까요?", "2026-12-01T01:00:00Z")], [], now, book), [])
})

test("후보 합치기 — 임베딩 상위 뒤에 기다리는 질문 · 방 최근 업무를 겹치지 않게, 풀 밖은 빼고 몫만큼", () => {
  const ranked = [{ taskId: "a", score: 0.72 }, { taskId: "b", score: 0.71 }]
  const out = mergeCandidates(ranked, [
    { via: "asked", ids: ["b", "x", "c"], max: 2 },
    { via: "room", ids: ["c", "d", "e"], max: 1 },
    { via: "open", ids: ["f"], max: 2 },
  ], ["a", "b", "c", "d", "e", "f"])
  assert.deepEqual(out.map((c) => [c.taskId, c.via ?? "rank"]), [["a", "rank"], ["b", "rank"], ["c", "asked"], ["d", "room"], ["f", "open"]])
  assert.equal(out.find((c) => c.taskId === "f")!.open, true)
  assert.equal(out.find((c) => c.taskId === "c")!.score, null)
  assert.ok(ROUTE.askedExtra >= 1 && ROUTE.roomExtra >= 0)
})

test("상태 한 줄이 있으면 후보 설명에 들어가고, 없으면 12/3 모양 그대로", () => {
  const c = card("t", "학생 근무 조건 회신", [r("me", "정우창", "여쭤봅니다", "2026-12-14T05:18:00Z")])
  assert.doesNotMatch(taskText(c), /마지막 대화/)
  assert.match(taskText({ ...c, state: "12/14 정우창→허채정 질문, 답 없음 · 20시간 전" }), /마지막 대화: 12\/14 정우창→허채정 질문, 답 없음/)
})

test("유형 고르기 — 유형 키가 선택지, card 는 X 로", () => {
  const a = kindAsk([{ key: "record", label: "연혁", llmDescription: "행사 · 수상" }, { key: "card", label: "지식 카드" }, { key: "org", label: "기관" }])
  assert.deepEqual(Object.keys(a.criteria), ["record", "org", "X"])
})

test("실행 기록 제목", () => {
  assert.equal(routeTitle("dry", [{ from: "body", start: 0, end: 3, class: "both" }, { from: "body", start: 4, end: 9, class: "chat" }], 0.123), "글 분류 dry · 조각 2 · 업무 1 · 지식 1 · 0.12원")
})

// ─── Jev 여러 문항 ───

const q = { state: { piece: "가: 견적 보냈습니다" }, questions: { work: { instructions: "i", criteria: { Y: "y", N: "n" } }, knowledge: { instructions: "i", criteria: { Y: "y", N: "n" } } } }

test("Jev 여러 문항 — 요청 모양 · ZDR · 모델 고정", () => {
  const b = jevManyBody(q)
  assert.equal(b.model, JEV_MODEL)
  assert.deepEqual(b.providerOptions, { gateway: { zeroDataRetention: true } })
  assert.deepEqual(Object.keys(b.questions), ["work", "knowledge"])
  assert.equal(b.questions.work.type, "choice")
})

const fakeFetch = (body: unknown, status = 200): typeof fetch =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), JEV_URL)
    assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer k")
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch

test("Jev 여러 문항 — 답을 문항별로 받고 비용을 계산한다", async () => {
  const call = gatewayJevMany({
    key: "k",
    fetchImpl: fakeFetch({ answers: { work: { type: "choice", choice: "Y", probabilities: { Y: 0.9, N: 0.1 } }, knowledge: { type: "choice", choice: "N", probabilities: { Y: 0.2, N: 0.8 } } }, usage: { input_tokens: 1000 } }),
  })
  const out = await call(q)
  assert.equal(out.answers.work.choice, "Y")
  assert.equal(out.answers.knowledge.probabilities.N, 0.8)
  assert.ok(out.costKrw > 0)
})

test("Jev 여러 문항 — 키 없음 · HTTP 실패 · 한 문항이라도 모양이 틀리면 실패", async () => {
  await assert.rejects(gatewayJevMany({ key: "" })(q), JevError)
  await assert.rejects(gatewayJevMany({ key: "k", fetchImpl: fakeFetch({}, 500) })(q), /HTTP 500/)
  await assert.rejects(gatewayJevMany({ key: "k", fetchImpl: fakeFetch({ answers: { work: { type: "choice", choice: "Y" } } }) })(q), /knowledge/)
  await assert.rejects(gatewayJevMany({ key: "k", fetchImpl: fakeFetch({ answers: { work: { type: "choice", choice: "Q" }, knowledge: { type: "choice", choice: "N" } } }) })(q), /work/)
})

test("자리표시만 있는 글은 본문 없음 — 글귀가 있으면 그대로", () => {
  for (const c of ["Photo", " 사진 ", "File: 견적.pdf", "이모티콘", "__TASK_CREATED__x"]) assert.equal(bodyOf(c), "", c)
  assert.equal(bodyOf(" 사진 보내드립니다 "), "사진 보내드립니다")
})

test("지원사업 신청 · 선정은 연혁(record), grant_decision 은 선정 뒤 수행과제 — 두 설명이 겹치지 않는다(2026-12-15 정우창)", async () => {
  const { OBJECT_TYPES } = await import("../index")
  const { kindAsk, KIND_INSTRUCTIONS } = await import("./route-rules")
  const c = kindAsk(OBJECT_TYPES).criteria
  assert.ok(c.record.includes("선정"))
  assert.ok(c.grant_decision.startsWith("수행과제 — "))
  assert.ok(c.grant_decision.includes("record(연혁·실적)다"), "선정 통보는 record 로 보낸다고 적는다")
  for (const k of Object.keys(c)) assert.ok(c[k].length <= 320, `${k} 기준 문구가 너무 길다`)
  assert.ok(KIND_INSTRUCTIONS.includes("record (company history)"))
})

// 지키는 것: 저녁 사례 ② — 질의 · Jev state 맨 앞에 글 시각과 「내일 = 실제 날짜」 가 들어간다
test("날짜 맥락 — 질의 · 조각 state", () => {
  const at = new Date("2026-12-15T01:43:00Z")
  const q = retrieveQuery("김아리", "내일 저녁 시간 장소 알려주세요", [{ author: "허채정", content: "공지" }], at)
  assert.equal(q.split("\n")[0], "(글 시각) 2026-12-15(화) 10:43 KST · 내일 = 12/16(수)")
  assert.equal(q.split("\n").length, 3)
  const st = pieceState("김아리", [{ start: 0, end: 5, text: "내일 저녁", from: "body" }], 0, [], at)
  assert.equal(st.date, "2026-12-15(화) 10:43 KST · 내일 = 12/16(수)")
  assert.equal(pieceState("김아리", [{ start: 0, end: 5, text: "내일 저녁", from: "body" }], 0, []).date, undefined)
})

// 지키는 것: 같은 사람 · 같은 날 제안이 먼저 합쳐지고, 그다음 실제 업무 · 다른 제안 중 문턱 넘은 더 가까운 쪽으로 묻기, 아무것도 안 넘으면 새 업무 그대로
test("새 업무 제안 줄이기", () => {
  const me = { authorId: "u1", day: "2026-12-15" }
  const props = [
    { ref: "m1:0", authorId: "u1", day: "2026-12-15", score: 0.74 },
    { ref: "m2:0", authorId: "u2", day: "2026-12-15", score: 0.81 },
    { ref: "m3:0", authorId: "u1", day: "2026-12-14", score: 0.6 },
  ]
  const near = nearest([{ taskId: "t1", score: 0.77 }, { taskId: "t2", score: 0.7 }], props, me)
  assert.deepEqual(near, { task: { kind: "task", id: "t1", score: 0.77 }, proposal: { kind: "proposal", id: "m2:0", score: 0.81 }, same: { kind: "same", id: "m1:0", score: 0.74 } })
  const at = { sameDayAt: 0.72, dupTaskAt: 0.75, dupProposalAt: 0.8 }
  assert.deepEqual(dedupNew(near, at), { action: "join_proposal", hit: near.same })
  assert.deepEqual(dedupNew(near, { ...at, sameDayAt: 0.9 }), { action: "ask", hit: near.proposal })
  assert.deepEqual(dedupNew(near, { ...at, sameDayAt: 0.9, dupProposalAt: 0.9 }), { action: "ask", hit: near.task })
  assert.equal(dedupNew(near, { sameDayAt: 0.9, dupTaskAt: 0.9, dupProposalAt: 0.9 }), null)
  assert.equal(dedupNew(nearest([], [], me), at), null)
  assert.equal(proposalDoc("허채정", "12월 16일   저녁 식사 w. 이제훈 이사님").split("\n")[0], "[업무] (새 업무 제안) 12월 16일 저녁 식사 w. 이제훈 이사님")
})
