// 목 메일 서버 — 메모리 안의 받은함 · 보낸함. MAIL_TRANSPORT=mock 일 때 transport.ts 가 고른다. 실제 웍스에 닿지 않는다.
//   비밀번호 "mock-ok" → 성공, "mock-imap-off" → IMAP 꺼짐, "mock-down" → 연결 실패, 그 밖 → 비밀번호 틀림
//   주소가 "long-thread" 로 시작하면 열두 통이 이어진 스레드 하나를 더 넣는다(가운데 접기 시험)
//   받는 사람이 "smtp-down" 으로 시작하면 보내기(send)가 연결 실패
//   주소가 "sync-down" 으로 시작하면 연결은 되고 가져오기(list)만 연결 실패 — 화면의 실패 이유 · 다시 시도를 본다
//   주소가 "store-down" 으로 시작하면 읽음 바꾸기(store)만 실패 — 화면은 막히지 않고 다음 가져오기가 다시 하는지 본다
// 읽음: 받은함 첫 통(견적 문의)만 읽은 것, 나머지 받은 메일은 안 읽은 것. 보낸함은 모두 읽은 것
// 주소마다 처음 열 때 견본 메일 몇 통(스레드 둘 · 헤더 없는 회신 · HTML · 첨부)을 넣는다. 보낸 메일은 globalThis 에 남아 시험이 읽는다.
import nodemailer from "nodemailer"
import type { Creds, FetchedMessage, Folder, MailTransport } from "./transport"

interface Box {
  uidValidity: string
  next: number
  items: FetchedMessage[]
}
interface Store {
  boxes: Map<string, Record<Folder, Box>>
  outbox: { address: string; envelope: { from: string; to: string[] }; raw: string }[]
  drafts?: Map<string, Box>
}

const g = globalThis as unknown as { __omnisMailMock?: Store }
export function mockStore(): Store {
  g.__omnisMailMock ??= { boxes: new Map(), outbox: [] }
  return g.__omnisMailMock
}

async function build(opts: nodemailer.SendMailOptions & { messageId?: string }): Promise<Buffer> {
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" })
  const info = await t.sendMail(opts)
  return info.message as Buffer
}

async function seed(address: string): Promise<Record<Folder, Box>> {
  const day = (d: number, h = 10) => new Date(Date.UTC(2026, 11, d, h - 9))
  const client = '"김민수 (가나바이오)" <minsu@ganabio.example>'
  const inbox: Buffer[] = [
    await build({ from: client, to: address, subject: "ADDGEL 샘플 견적 문의", date: day(8), messageId: "<q1@ganabio.example>", text: "안녕하세요, 가나바이오 김민수입니다.\nADDGEL 10mL 샘플 3개 견적 부탁드립니다.\n\n감사합니다." }),
    await build({
      from: client, to: address, cc: "jiyoung@ganabio.example", subject: "RE: ADDGEL 샘플 견적 문의", date: day(10),
      messageId: "<q3@ganabio.example>", inReplyTo: "<s1@haddscience.example>", references: ["<q1@ganabio.example>", "<s1@haddscience.example>"],
      text: "견적 잘 받았습니다. 발주서 첨부드립니다.\n\n-----Original Message-----\nFrom: 하드사이언스\nSent: 2026-12-09\n\n견적서 보내드립니다.",
      attachments: [{ filename: "발주서.pdf", content: Buffer.from("%PDF-1.4 mock"), contentType: "application/pdf" }],
    }),
    await build({
      from: '"박서연 (한국생명연)" <seoyeon@kribb.example>', to: address, subject: "공동연구 회의 일정", date: day(11, 14),
      messageId: "<k1@kribb.example>",
      html: '<p>다음 주 <b>화요일 오후 2시</b> 어떠신가요?</p><p><a href="https://kribb.example/room">회의실 안내</a></p><script>alert(1)</script>',
      text: "다음 주 화요일 오후 2시 어떠신가요?",
    }),
    // 헤더 없이 제목만 이어지는 회신(웹메일에서 새로 쓴 것)
    await build({ from: '"박서연 (한국생명연)" <seoyeon@kribb.example>', to: address, subject: "Re: 공동연구 회의 일정", date: day(12, 9), messageId: "<k3@kribb.example>", text: "그럼 화요일에 뵙겠습니다.\n\n> 화요일 좋습니다.\n> 장소는 본관입니다." }),
  ]
  const sent: Buffer[] = [
    await build({
      from: address, to: client, subject: "RE: ADDGEL 샘플 견적 문의", date: day(9), messageId: "<s1@haddscience.example>",
      inReplyTo: "<q1@ganabio.example>", references: ["<q1@ganabio.example>"], text: "견적서 보내드립니다.\n\n-----Original Message-----\nFrom: 김민수\n\n견적 부탁드립니다.",
    }),
    await build({ from: address, to: '"박서연 (한국생명연)" <seoyeon@kribb.example>', subject: "RE: 공동연구 회의 일정", date: day(11, 16), text: "화요일 좋습니다.\n장소는 본관입니다." }),
  ]
  // 주소가 "inline-img" 로 시작하면 — 본문 안 그림(cid) · 같은 그림 사본 · 사진 첨부 둘(같은 것) · PDF 하나가 든 전달 메일(UID 3721 꼴)
  if (address.toLowerCase().startsWith("inline-img")) {
    const { default: sharp } = await import("sharp")
    const solid = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } })
    const logo = await solid(160, 40, "#1d4ed8").png().toBuffer()
    const photo = await solid(1200, 900, "#16a34a").jpeg().toBuffer()
    const chart = await solid(800, 600, "#f59e0b").png().toBuffer()
    inbox.push(
      await build({
        from: '"허채정" <chaejeong@haddscience.example>', to: address, subject: "Fwd: 시약 주문 관련", date: day(12, 15), messageId: "<img1@haddscience.example>",
        html: '<p>확인 부탁드립니다.</p><p><img src="cid:logo@sig" width="160" height="40"></p><p>-----Original Message-----</p><p>주문서와 사진 보내드립니다.</p>',
        text: "확인 부탁드립니다.",
        attachments: [
          { filename: "image001.png", content: logo, contentType: "image/png", cid: "logo@sig" },
          { filename: "photo.jpg", content: photo, contentType: "image/jpeg" },
          { filename: "chart.png", content: chart, contentType: "image/png" },
          { filename: "image001.png", content: logo, contentType: "image/png" },
          { filename: "photo.jpg", content: photo, contentType: "image/jpeg" },
          { filename: "주문서.pdf", content: Buffer.from("%PDF-1.4 mock"), contentType: "application/pdf" },
        ],
      }),
    )
  }
  if (address.toLowerCase().startsWith("long-thread")) {
    const partner = '"최지훈 (다온랩)" <jihoon@daon.example>'
    let refs: string[] = []
    for (let i = 1; i <= 12; i++) {
      const id = `<long${i}@thread.example>`
      const mine = i % 2 === 0
      const msg = await build({
        from: mine ? address : partner, to: mine ? partner : address, subject: i === 1 ? "시료 분석 일정 조율" : "RE: 시료 분석 일정 조율",
        date: new Date(Date.UTC(2026, 10, i, 1)), messageId: id, ...(refs.length ? { inReplyTo: refs[refs.length - 1], references: refs } : {}),
        text: `${i}번째 메일입니다.`,
      })
      refs = [...refs, id]
      ;(mine ? sent : inbox).push(msg)
    }
  }
  const box = (list: Buffer[], seen: (i: number) => boolean): Box => ({ uidValidity: "1", next: list.length + 1, items: list.map((source, i) => ({ uid: i + 1, source, seen: seen(i) })) })
  return { INBOX: box(inbox, (i) => i === 0), SENT: box(sent, () => true) }
}

async function boxesOf(address: string) {
  const s = mockStore()
  const key = address.toLowerCase()
  if (!s.boxes.has(key)) s.boxes.set(key, await seed(address))
  return s.boxes.get(key)!
}

function check(c: Creds) {
  if (c.password === "mock-ok") return
  const e = new Error(c.password === "mock-imap-off" ? "IMAP is disabled for this account" : c.password === "mock-down" ? "connect ECONNREFUSED" : "AUTHENTICATIONFAILED Invalid credentials")
  if (c.password === "mock-down") (e as { code?: string }).code = "ECONNREFUSED"
  throw e
}

export const mockTransport: MailTransport = {
  async verify(c) {
    try {
      check(c)
      return { ok: true }
    } catch (e) {
      const { classifyError } = await import("./transport")
      return classifyError(e)
    }
  },
  async list(c, folder, q) {
    check(c)
    if (c.address.toLowerCase().startsWith("sync-down")) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    const b = (await boxesOf(c.address))[folder]
    const after = q.afterUid ?? 0
    return { uidValidity: b.uidValidity, uids: b.items.map((m) => m.uid).filter((u) => u > after) }
  },
  async fetchUids(c, folder, uids) {
    check(c)
    const want = new Set(uids)
    return { messages: (await boxesOf(c.address))[folder].items.filter((m) => want.has(m.uid)).map((m) => ({ ...m, seen: !!m.seen })), tried: uids }
  },
  async session(c, fn) {
    check(c)
    return fn({
      list: (folder, q) => mockTransport.list(c, folder, q),
      fetchUids: (folder, uids) => mockTransport.fetchUids(c, folder, uids),
      // CONDSTORE 없는 서버처럼 — uids 를 주면 그것만, 아니면 전부(웍스와 같다)
      async flags(folder, q) {
        const items = (await boxesOf(c.address))[folder].items
        const want = q.uids ? new Set(q.uids) : null
        const picked = items.filter((m) => !want || want.has(m.uid))
        return { seen: picked.filter((m) => m.seen).map((m) => m.uid), unseen: picked.filter((m) => !m.seen).map((m) => m.uid), modseq: null, condstore: false }
      },
      async store(folder, uids, seen) {
        if (c.address.toLowerCase().startsWith("store-down")) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
        const want = new Set(uids)
        for (const m of (await boxesOf(c.address))[folder].items) if (want.has(m.uid)) m.seen = seen
      },
    })
  },
  async source(c, folder, uid) {
    check(c)
    return (await boxesOf(c.address))[folder].items.find((m) => m.uid === uid)?.source ?? null
  },
  async send(c, raw, envelope) {
    check(c)
    // 받는 사람이 smtp-down 으로 시작하면 SMTP 연결 실패 — 화면의 실패 줄 · 다시 시도를 본다
    if (envelope.to.some((a) => a.toLowerCase().startsWith("smtp-down"))) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    mockStore().outbox.push({ address: c.address, envelope, raw: raw.toString("utf8") })
  },
  async appendSent(c, raw) {
    check(c)
    const b = (await boxesOf(c.address)).SENT
    b.items.push({ uid: b.next++, source: raw, seen: true })
  },
  // 임시보관함 — 주소가 "drafts-down" 으로 시작하면 저장이 연결 실패
  async drafts(c, limit) {
    check(c)
    return [...draftsOf(c.address).items].sort((a, b) => b.uid - a.uid).slice(0, limit)
  },
  async draftSource(c, uid) {
    check(c)
    return draftsOf(c.address).items.find((m) => m.uid === uid)?.source ?? null
  },
  async appendDraft(c, raw, replaceUid) {
    check(c)
    if (c.address.toLowerCase().startsWith("drafts-down")) throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })
    const b = draftsOf(c.address)
    const uid = b.next++
    b.items.push({ uid, source: raw, seen: true })
    if (replaceUid) b.items = b.items.filter((m) => m.uid !== replaceUid)
    return uid
  },
  async deleteDraft(c, uid) {
    check(c)
    const b = draftsOf(c.address)
    b.items = b.items.filter((m) => m.uid !== uid)
  },
}

function draftsOf(address: string): Box {
  const s = mockStore()
  s.drafts ??= new Map()
  const key = address.toLowerCase()
  if (!s.drafts.has(key)) s.drafts.set(key, { uidValidity: "1", next: 1, items: [] })
  return s.drafts.get(key)!
}
