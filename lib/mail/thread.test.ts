import { test } from "node:test"
import assert from "node:assert/strict"
import { buildThreads, normalizeSubject, type ThreadInput } from "./thread"
import { splitQuotedHtml, splitQuotedText } from "./quote"
import { sanitizeMailHtml } from "./sanitize"
import { forwardSubject, quotedOriginal, replyRecipients, replySubject, replyThreadHeaders, type ReplySource } from "./compose"
import { openSecret, sealSecret } from "./crypto"

const ME = "me@hadd.com"
let n = 0
const msg = (p: Partial<ThreadInput>): ThreadInput => ({
  id: `m${++n}`,
  messageId: null,
  inReplyTo: null,
  references: [],
  subject: "견적 문의",
  fromAddress: "kim@client.com",
  to: [{ address: ME }],
  cc: [],
  date: new Date(2026, 11, n),
  ...p,
})
const groups = (list: ThreadInput[]) => {
  const t = buildThreads(list, ME)
  return list.map((m) => t.get(m.id))
}

test("제목 정규화 — Re · RE · FW · Fwd · 답장 · 전달 머리말을 겹쳐도 걷는다", () => {
  assert.equal(normalizeSubject("RE: RE: Fw: 견적 문의"), "견적 문의")
  assert.equal(normalizeSubject("답장: 전달: [FW] 견적  문의"), "견적 문의")
  assert.equal(normalizeSubject("Re[2]: Sample"), "sample")
  assert.equal(normalizeSubject("Recap of meeting"), "recap of meeting")
})

test("제목 정규화 — 웹메일이 머리 뒤 공백을 + 로 남겨도 걷고, 제목 안의 + 는 둔다", () => {
  // 대학 웹메일 답장 모양: 'Re:RE:+…' · 'Re:Re:+…' · 'Re: Re:+…'
  assert.equal(normalizeSubject("Re:RE:+홍길동, 협약서 송부"), "홍길동, 협약서 송부")
  assert.equal(normalizeSubject("Re:Re:+홍길동, 협약서 송부"), "홍길동, 협약서 송부")
  assert.equal(normalizeSubject("Re: Re:+홍길동, 협약서 송부"), "홍길동, 협약서 송부")
  assert.equal(normalizeSubject("RE:+ +FW:+홍길동, 협약서 송부"), "홍길동, 협약서 송부")
  assert.equal(normalizeSubject("답장:　전달:+견적 문의"), "견적 문의")
  // 머리 바로 뒤가 아닌 + 는 제목의 일부
  assert.equal(normalizeSubject("C++ 교육 일정"), "c++ 교육 일정")
  assert.equal(normalizeSubject("Re: C++ 교육 일정"), "c++ 교육 일정")
  assert.equal(normalizeSubject("+1 확인"), "+1 확인")
  assert.equal(normalizeSubject("Re: 1+1 행사"), "1+1 행사")
})

test("헤더 없는 웹메일 답장('Re:RE:+…')이 헤더로 이어진 첫 메일 · 내 답장과 한 스레드", () => {
  const prof = "prof@univ.ac.kr"
  const first = msg({ messageId: "<f@univ>", subject: "홍길동, 협약서 송부", fromAddress: prof, date: new Date("2026-12-14T01:29:30Z") })
  const mine = msg({
    messageId: "<s@hadd>",
    inReplyTo: "<f@univ>",
    references: ["<f@univ>"],
    subject: "RE: 홍길동, 협약서 송부",
    fromAddress: ME,
    to: [{ address: prof }],
    cc: [{ address: "lee@hadd.com" }],
    date: new Date("2026-12-14T06:00:21Z"),
  })
  // 연결 헤더 없음 · 머리 뒤 +
  const back = msg({ messageId: "<b@univ>", subject: "Re:RE:+홍길동, 협약서 송부", fromAddress: prof, date: new Date("2026-12-14T06:11:10Z") })
  const g = groups([first, mine, back])
  assert.deepEqual(g, [first.id, first.id, first.id])
})

test("헤더가 없으면 제목 · 상대가 같아도 30일이 넘게 지난 메일은 새 스레드, 헤더로 이어지면 기간과 상관없이 잇는다", () => {
  const a = msg({ subject: "월간 정산", date: new Date("2026-09-01T00:00:00Z") })
  const b = msg({ subject: "RE: 월간 정산", date: new Date("2026-09-20T00:00:00Z") })
  // b 에서 30일 안 — 이어진다
  const c = msg({ subject: "Re:+월간 정산", date: new Date("2026-10-19T00:00:00Z") })
  // c 에서 31일 — 새 스레드
  const d = msg({ messageId: "<d@x>", subject: "월간 정산", date: new Date("2026-11-19T00:01:00Z") })
  // 헤더로 d 에 잇는 답장은 석 달 뒤여도 d 스레드
  const e = msg({ inReplyTo: "<d@x>", subject: "RE: 월간 정산", date: new Date("2027-02-20T00:00:00Z") })
  const g = groups([a, b, c, d, e])
  assert.deepEqual(g, [a.id, a.id, a.id, d.id, d.id])
})

test("헤더가 있으면 Message-ID · In-Reply-To · References 로 받은함 · 보낸함을 가로질러 잇는다", () => {
  const a = msg({ messageId: "<a@x>", subject: "견적 문의" })
  const b = msg({ messageId: "<b@x>", inReplyTo: "<a@x>", subject: "RE: 견적 문의", fromAddress: ME, to: [{ address: "kim@client.com" }] })
  const c = msg({ messageId: "<c@x>", references: ["<a@x>", "<b@x>"], subject: "제목을 바꿨다" })
  const other = msg({ messageId: "<z@x>", subject: "다른 일", fromAddress: "lee@else.com" })
  const g = groups([a, b, c, other])
  assert.equal(g[0], a.id)
  assert.equal(g[1], a.id)
  assert.equal(g[2], a.id)
  assert.equal(g[3], other.id)
})

test("헤더가 없으면 제목 + 상대로 묶고, 상대가 다르면 같은 제목이어도 따로 둔다", () => {
  const a = msg({ subject: "샘플 발송" })
  const b = msg({ subject: "RE: 샘플 발송", fromAddress: ME, to: [{ address: "kim@client.com" }] })
  const c = msg({ subject: "샘플 발송", fromAddress: "park@other.com" })
  const g = groups([a, b, c])
  assert.equal(g[0], g[1])
  assert.notEqual(g[0], g[2])
})

test("FW 가 섞여도 같은 상대면 한 스레드, 헤더 묶음과 제목 묶음이 합쳐진다", () => {
  const a = msg({ messageId: "<p@x>", subject: "계약서" })
  const b = msg({ messageId: "<q@x>", inReplyTo: "<p@x>", subject: "RE: 계약서", fromAddress: ME, to: [{ address: "kim@client.com" }] })
  // 헤더가 끊긴 전달 — 같은 상대에게 보냈다
  const c = msg({ messageId: "<r@x>", subject: "FW: 계약서", fromAddress: ME, to: [{ address: "kim@client.com" }] })
  const g = groups([a, b, c])
  assert.deepEqual(new Set(g), new Set([a.id]))
})

test("같은 Message-ID 사본(받은함 · 보낸함)은 한 스레드", () => {
  const a = msg({ messageId: "<same@x>" })
  const b = msg({ messageId: "<SAME@x>", subject: "아무 제목" })
  const g = groups([a, b])
  assert.equal(g[0], g[1])
})

test("인용 접기 — Original Message · 작성: · From/Sent 머리 · 끝의 > 인용", () => {
  assert.deepEqual(splitQuotedText("네 확인했습니다.\n\n-----Original Message-----\nFrom: a\n본문"), {
    body: "네 확인했습니다.",
    quoted: "-----Original Message-----\nFrom: a\n본문",
  })
  assert.equal(splitQuotedText("좋습니다\n\n2026년 12월 1일 (월) 오후 3:00, 김철수 님이 작성:\n> 원문").body, "좋습니다")
  assert.equal(splitQuotedText("받았습니다\n보낸 사람: 김철수\n보낸 날짜: 12월 1일\n원문").body, "받았습니다")
  // 「보낸 사람」 이 본문 안에 그냥 있으면 자르지 않는다
  assert.equal(splitQuotedText("보낸 사람: 이름 칸을 채워 주세요\n고맙습니다").quoted, "")
  assert.deepEqual(splitQuotedText("답장\n\n> 원문 1\n> 원문 2\n"), { body: "답장", quoted: "> 원문 1\n> 원문 2" })
  // 첫 줄부터 인용이면(전달만) 그대로 보인다
  assert.equal(splitQuotedText("-----Original Message-----\nFrom: a").quoted, "")
})

test("HTML 인용 접기 — 가장 앞선 표식에서 자르고, 앞이 비면 자르지 않는다", () => {
  const h = '<p>확인</p><div id="divRplyFwdMsg">From: a</div><blockquote>x</blockquote>'
  assert.deepEqual(splitQuotedHtml(h), { body: "<p>확인</p>", quoted: '<div id="divRplyFwdMsg">From: a</div><blockquote>x</blockquote>' })
  assert.equal(splitQuotedHtml("<blockquote>전부 인용</blockquote>").quoted, "")
})

test("HTML 정리 — 스크립트 · 스타일 · 이벤트 · style 속성을 걷고 링크는 새 창", () => {
  const out = sanitizeMailHtml('<style>p{color:red}</style><p style="color:red" onclick="x()">안녕<script>alert(1)</script></p><a href="javascript:x">j</a><a href="https://a.com">a</a><img src="http://t.com/p.gif"><iframe src="https://x"></iframe>')
  assert.equal(out.includes("script"), false)
  assert.equal(out.includes("color"), false)
  assert.equal(out.includes("onclick"), false)
  assert.equal(out.includes("javascript"), false)
  assert.equal(out.includes("iframe"), false)
  assert.equal(out.includes("http://t.com"), false)
  assert.match(out, /<a href="https:\/\/a\.com" target="_blank" rel="noopener noreferrer nofollow">a<\/a>/)
  assert.match(out, /<p>안녕<\/p>/)
})

const src = (p: Partial<ReplySource>): ReplySource => ({
  messageId: "<m1@x>",
  references: ["<m0@x>"],
  subject: "견적 문의",
  fromAddress: "kim@client.com",
  fromName: "김철수",
  to: [{ address: ME }, { address: "lee@hadd.com" }],
  cc: [{ address: "park@client.com" }],
  date: new Date("2026-12-01T06:00:00Z"),
  text: "견적서 부탁드립니다.",
  ...p,
})

test("회신 — 제목 RE: · 받는 사람 · 전체답장 참조 · 스레드 머리", () => {
  assert.equal(replySubject("견적 문의"), "RE: 견적 문의")
  assert.equal(replySubject("Re: 견적 문의"), "Re: 견적 문의")
  assert.equal(forwardSubject("견적 문의"), "FW: 견적 문의")
  assert.equal(forwardSubject("Fwd: 견적 문의"), "Fwd: 견적 문의")
  assert.equal(forwardSubject("RE: 견적 문의"), "FW: RE: 견적 문의")
  assert.deepEqual(replyRecipients(src({}), ME, false), { to: [{ name: "김철수", address: "kim@client.com" }], cc: [] })
  assert.deepEqual(replyRecipients(src({}), ME, true).cc.map((a) => a.address), ["lee@hadd.com", "park@client.com"])
  // 마지막이 내가 보낸 것이면 그때 받은 사람에게
  const mine = src({ fromAddress: ME, to: [{ address: "kim@client.com" }], cc: [{ address: ME }, { address: "park@client.com" }] })
  assert.deepEqual(replyRecipients(mine, ME, true), { to: [{ address: "kim@client.com" }], cc: [{ address: "park@client.com" }] })
  assert.deepEqual(replyThreadHeaders(src({})), { inReplyTo: "<m1@x>", references: ["<m0@x>", "<m1@x>"] })
  assert.match(quotedOriginal(src({})), /^-----Original Message-----\nFrom: 김철수 <kim@client\.com>[\s\S]*견적서 부탁드립니다\.$/)
})

test("비밀번호 암호화 — 되돌리면 같고, 키가 다르면 열리지 않는다", () => {
  const k1 = Buffer.alloc(32, 1).toString("base64")
  const k2 = Buffer.alloc(32, 2).toString("base64")
  const sealed = sealSecret("app-pass-123", k1)
  assert.notEqual(sealed, sealSecret("app-pass-123", k1))
  assert.equal(openSecret(sealed, k1), "app-pass-123")
  assert.throws(() => openSecret(sealed, k2))
})
