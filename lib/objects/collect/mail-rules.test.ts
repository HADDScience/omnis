// 글마다 처리의 메일 원천 — 순수 규칙. 실행: pnpm test:unit. DB 를 쓰는 길은 tests/feature/collect-mail.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import type { RunResult } from "../classify/pipeline"
import { FILL_VERSION } from "@/lib/mail/sync-plan"
import { collectMailRunId, collectRunId } from "./ids"
import { incrementalFolders, mailCatchUp, mailCollectFor, mailContent, mailFresh, mailNewText, mailNoise, mailSafeResult } from "./mail-rules"

const inbox = (fromAddress: string, subject = "견적 문의드립니다", text = "안녕하세요. 지난번 말씀드린 샘플 견적 부탁드립니다.") => ({ folder: "INBOX", fromAddress, subject, text })

test("거르기 — 자동 발신 · 알림 서비스 · (광고) 제목 · 수신 거부 문구", () => {
  assert.equal(mailNoise(inbox("noreply@worksmobile.com")), "자동 발신 주소")
  assert.equal(mailNoise(inbox("no-reply@accounts.example.com")), "자동 발신 주소")
  assert.equal(mailNoise(inbox("MAILER-DAEMON@haddscience.com")), "자동 발신 주소")
  assert.equal(mailNoise(inbox("newsletter@kbio.or.kr")), "자동 발신 주소")
  assert.equal(mailNoise(inbox("notifications@github.com")), "자동 발신 주소")
  assert.equal(mailNoise(inbox("hello@mail.notion.so")), "알림 서비스")
  assert.equal(mailNoise(inbox("jobs@linkedin.com")), "알림 서비스")
  assert.equal(mailNoise(inbox("sales@vendor.co.kr", "(광고) 연말 특가 안내")), "광고 제목")
  assert.equal(mailNoise(inbox("sales@vendor.co.kr", "[광고] 신제품")), "광고 제목")
  assert.equal(mailNoise(inbox("info@vendor.co.kr", "12월 소식", "새 소식입니다 ... 수신거부를 원하시면 여기를 누르세요")), "수신 거부 문구")
})

test("거르기 — 거래처 · 기관 · 사내 · 처음 연락한 곳 · 보낸 메일은 남긴다", () => {
  assert.equal(mailNoise(inbox("kim@newpartner.co.kr")), null) // 처음 연락한 거래처
  assert.equal(mailNoise(inbox("ljcpatent@gmail.com", "Re: 상표 출원 건")), null)
  assert.equal(mailNoise(inbox("manager@kddf.or.kr", "과제 협약 서류 안내")), null)
  assert.equal(mailNoise(inbox("chae@haddscience.com", "내일 회의")), null)
  assert.equal(mailNoise(inbox("info@lab-supplier.com", "주문하신 시약 출고 안내")), null) // info@ 는 거래처가 쓴다
  assert.equal(mailNoise({ folder: "SENT", fromAddress: "noreply@x.com", subject: "(광고)", text: "수신거부" }), null)
})

test("인용 자르기 — Original Message · 날짜 … 작성: · > 줄 · On … wrote:", () => {
  assert.equal(mailNewText("네, 목요일에 뵙겠습니다.\n\n-----Original Message-----\nFrom: a\n지난 메일"), "네, 목요일에 뵙겠습니다.")
  assert.equal(mailNewText("확인했습니다.\n2026년 12월 14일 (일) 오후 3:01, 김철수 <kim@x.com>님이 작성:\n> 원문"), "확인했습니다.")
  assert.equal(mailNewText("Thanks.\n\nOn Mon, Dec 14, 2026 at 3:01 PM Kim <kim@x.com> wrote:\n> hi"), "Thanks.")
  assert.equal(mailNewText("> 위 내용\n중간에 답합니다\n> 다른 인용\n끝"), "중간에 답합니다\n끝")
  assert.equal(mailNewText("보내 드립니다.\n\n보낸 사람: 홍길동\n보낸 날짜: 2026-12-14\n받는 사람: 나\n제목: 원문"), "보내 드립니다.")
  // 본문 안의 「보낸 사람:」 한 줄은 인용 머리가 아니다
  assert.equal(mailNewText("보낸 사람: 대표님 확인 부탁\n내용"), "보낸 사람: 대표님 확인 부탁\n내용")
  // 전달만 한 메일은 새로 쓴 것이 없다
  assert.equal(mailNewText("---------- Forwarded message ---------\nFrom: x\n원문"), "")
})

test("메일 → 글 — 제목 한 줄 + 새로 쓴 본문, HTML 만 있으면 인용 앞만 글자로, 첨부 없음", () => {
  const a = mailContent({ subject: "Re:  견적  ", text: "단가 3만원으로 하겠습니다.\n-----Original Message-----\n옛 글", html: null })
  assert.equal(a.content, "제목: Re: 견적\n단가 3만원으로 하겠습니다.")
  const b = mailContent({ subject: "회의", text: "", html: "<p>내일&nbsp;10시</p><div class=\"gmail_quote\">옛 글</div>" })
  assert.equal(b.body, "내일 10시")
  assert.equal(mailContent({ subject: "x", text: "a".repeat(9000), html: null }).body.length, 4000)
})

test("새 메일만 — 보낸 날짜 하루 안, 상태가 있고 받을 것이 남지 않은 폴더만", () => {
  const now = new Date("2026-12-15T09:00:00Z")
  assert.equal(mailFresh(new Date("2026-12-15T01:00:00Z"), now), true)
  assert.equal(mailFresh(new Date("2026-12-13T09:00:00Z"), now), false)
  assert.equal(mailFresh(new Date("2026-12-16T09:00:00Z"), now), false)
  const at = new Date()
  const F = FILL_VERSION
  assert.deepEqual(incrementalFolders(null, at), [])
  assert.deepEqual(incrementalFolders({ INBOX: { uidValidity: "1", lastUid: 9, pending: [], filled: F } }, null), [])
  assert.deepEqual(incrementalFolders({ INBOX: { uidValidity: "1", lastUid: 9, pending: [], filled: F }, SENT: { uidValidity: "1", lastUid: 3, pending: [1, 2], filled: F } }, at), ["INBOX"])
  assert.deepEqual(incrementalFolders({ INBOX: { uidValidity: "1", lastUid: 9, filled: F }, SENT: { uidValidity: "1", lastUid: 3, filled: F } }, at), ["INBOX", "SENT"])
  // 빈 UID 메우기 전(#376 뒤 첫 가져오기)은 다시 채우기
  assert.deepEqual(incrementalFolders({ INBOX: { uidValidity: "1", lastUid: 9 }, SENT: { uidValidity: "1", lastUid: 3, filled: F - 1 } }, at), [])
})

test("대상 — collect.mail.users 의 id 만, 전원 없음", () => {
  assert.equal(mailCollectFor({ ids: ["u1"], all: false }, "u1"), true)
  assert.equal(mailCollectFor({ ids: ["u1"], all: false }, "u2"), false)
  assert.equal(mailCollectFor({ ids: [], all: true }, "u2"), false)
})

test("잠금 id — 채팅 글과 겹치지 않는다", () => {
  assert.equal(collectMailRunId("abc"), "collect-mail-abc")
  assert.notEqual(collectMailRunId("abc"), collectRunId("abc"))
})

test("실행 기록 — 메일 제목 · 본문 · 인용 · 까닭을 남기지 않는다", () => {
  const SECRET = "비밀계약금액3억"
  const res = {
    mode: "dry",
    samples: [
      {
        outcome: "would_create",
        typeKey: "record",
        title: SECRET,
        reason: `${SECRET} 때문`,
        confidence: 0.8,
        kind: "contract",
        organizer: SECRET,
        quotes: [SECRET],
        messageIds: ["m1"],
        droppedFields: ["organizer"],
        relation: { rel: "new", why: SECRET, target: null, candidates: 3, engine: "jev", compare: { jev: { rel: "new", item: null }, gemini: { rel: "new", item: null }, same: true } },
      },
    ],
    actions: [{ title: SECRET }],
    links: [{ title: SECRET }],
    outcomes: { would_create: 1 },
    seen: ["m1"],
  } as unknown as RunResult
  const safe = mailSafeResult(res)
  // writeRunLog 는 actions · links · updates 를 건수로만 남긴다 — 그 셋을 뺀 나머지가 기록에 들어간다
  const { actions, links, updates, ...stored } = safe
  assert.ok(!JSON.stringify(stored).includes(SECRET))
  assert.equal(actions.length, 1)
  assert.equal(links?.length, 1)
  assert.equal(updates, undefined)
  assert.equal(safe.samples[0].outcome, "would_create")
  assert.deepEqual(safe.samples[0].messageIds, ["m1"])
  assert.equal(safe.samples[0].relation?.rel, "new")
  assert.deepEqual(safe.seen, ["m1"])
})

test("가져오기 뒤 고르기 — 하루 안 · 기록 없음 · 알림 주소 아님, 이번에 저장한 것 먼저", () => {
  const now = new Date("2026-12-15T06:00:00Z")
  const startedAt = new Date("2026-12-15T05:59:50Z")
  const row = (id: string, date: string, createdAt: string, fromAddress = "kim@partner.co.kr", folder = "INBOX", subject = "견적 문의") => ({ id, date: new Date(date), createdAt: new Date(createdAt), folder, fromAddress, subject })
  const rows = [
    row("missed", "2026-12-15T04:40:00Z", "2026-12-15T04:41:00Z"), // nav 점이 먼저 가져간 메일 — 기록 없음
    row("doneOne", "2026-12-15T04:00:00Z", "2026-12-15T04:01:00Z"),
    row("gh", "2026-12-15T05:58:00Z", "2026-12-15T05:59:55Z", "notifications@github.com"),
    row("ad", "2026-12-15T05:58:00Z", "2026-12-15T05:59:55Z", "sales@vendor.co.kr", "INBOX", "(광고) 특가"),
    row("newB", "2026-12-15T05:59:00Z", "2026-12-15T05:59:55Z"),
    row("newA", "2026-12-15T05:58:30Z", "2026-12-15T05:59:55Z"),
    row("sent", "2026-12-15T05:50:00Z", "2026-12-15T05:59:56Z", "notifications@github.com", "SENT"), // 보낸 메일은 거르지 않는다
    row("old", "2026-12-14T05:00:00Z", "2026-12-15T05:59:55Z"),
  ]
  const picked = mailCatchUp(rows, { startedAt, now, done: new Set([collectMailRunId("doneOne")]) }).map((r) => r.id)
  assert.deepEqual(picked, ["sent", "newA", "newB", "missed"])
})
