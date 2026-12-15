// 회신 만들기 — 받는 사람 · 참조 · 제목 · In-Reply-To · References · 인용 원문. 순수 함수. 시험: lib/mail/compose.test.ts

export interface Addr {
  name?: string | null
  address: string
}

export interface ReplySource {
  messageId: string | null
  references: string[]
  subject: string
  fromAddress: string
  fromName: string | null
  to: Addr[]
  cc: Addr[]
  date: Date
  text: string
}

const low = (a: string) => a.trim().toLowerCase()
const uniq = (list: Addr[], skip: Set<string>) => {
  const seen = new Set(skip)
  return list.filter((a) => {
    const k = low(a.address)
    if (!k || seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** 「RE: 원제목」 — 이미 RE: 로 시작하면 그대로 */
export function replySubject(subject: string): string {
  const s = (subject ?? "").trim()
  return /^re\s*[:：]/i.test(s) ? s : `RE: ${s}`
}

/** 「FW: 원제목」 — 이미 FW: · Fwd: 로 시작하면 그대로 */
export function forwardSubject(subject: string): string {
  const s = (subject ?? "").trim()
  return /^(fw|fwd)\s*[:：]/i.test(s) ? s : `FW: ${s}`
}

/**
 * 회신 받는 사람. 마지막 메일이 남이 보낸 것이면 그 사람에게, 내가 보낸 것이면 그때 받은 사람들에게.
 * 전체답장이면 참조를 유지한다(나와 받는 사람은 뺀다).
 */
export function replyRecipients(last: ReplySource, me: string, all: boolean): { to: Addr[]; cc: Addr[] } {
  const mine = low(last.fromAddress) === low(me)
  const meSet = new Set([low(me)])
  const to = mine ? uniq(last.to, meSet) : [{ name: last.fromName, address: last.fromAddress }]
  if (!all) return { to, cc: [] }
  const skip = new Set([low(me), ...to.map((a) => low(a.address))])
  const cc = uniq(mine ? last.cc : [...last.to, ...last.cc], skip)
  return { to, cc }
}

/** In-Reply-To · References — 원 메일의 References 뒤에 원 메일 ID 를 붙인다 */
export function replyThreadHeaders(last: ReplySource): { inReplyTo?: string; references?: string[] } {
  if (!last.messageId) return {}
  const refs = [...last.references.filter(Boolean), last.messageId]
  return { inReplyTo: last.messageId, references: [...new Set(refs)] }
}

const fmtDate = (d: Date) =>
  new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "medium", timeStyle: "short" }).format(d)
const fmtAddr = (a: Addr) => (a.name ? `${a.name} <${a.address}>` : a.address)

/** 본문 뒤에 붙일 원문 — 웍스 · 아웃룩과 같은 「-----Original Message-----」 머리 */
export function quotedOriginal(last: ReplySource): string {
  const head = [
    "-----Original Message-----",
    `From: ${fmtAddr({ name: last.fromName, address: last.fromAddress })}`,
    `To: ${last.to.map(fmtAddr).join(", ")}`,
    ...(last.cc.length ? [`Cc: ${last.cc.map(fmtAddr).join(", ")}`] : []),
    `Sent: ${fmtDate(last.date)}`,
    `Subject: ${last.subject}`,
  ]
  return `${head.join("\n")}\n\n${last.text.trim()}`
}

/** 회신 · 전달 화면에서 받는 사람 · 제목 · 인용을 고쳐 보낼 때 — 빈 값은 원 메일에서 만든 기본값 */
export interface OutgoingEdits {
  kind: "reply" | "forward"
  /** 전체답장 — 받는 사람을 고치지 않았을 때만 쓴다 */
  all?: boolean
  to?: Addr[]
  cc?: Addr[]
  subject?: string
  text: string
  /** 화면이 인용을 본문에 이미 넣었다 — 서버가 다시 붙이지 않는다 */
  quoted?: boolean
}

/** 회신 · 전달로 나갈 받는 사람 · 참조 · 제목 · 본문 · 스레드 머리. 순수 함수 */
export function outgoingParts(src: ReplySource, me: string, e: OutgoingEdits) {
  const auto = e.kind === "reply" ? replyRecipients(src, me, !!e.all) : { to: [], cc: [] }
  const subject = e.subject?.trim() || (e.kind === "reply" ? replySubject(src.subject) : forwardSubject(src.subject))
  return {
    to: e.to ?? auto.to,
    cc: e.cc ?? auto.cc,
    subject,
    text: e.quoted ? e.text : `${e.text.trim()}\n\n${quotedOriginal(src)}`,
    headers: e.kind === "reply" ? replyThreadHeaders(src) : {},
  }
}

/** SMTP 봉투의 받는 주소 — 받는 사람 · 참조 · 숨은참조, 대소문자 무시 중복 없이. 숨은참조는 머리에 쓰지 않고 여기에만 든다 */
export function envelopeRecipients(to: Addr[], cc: Addr[], bcc: Addr[] = []): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const a of [...to, ...cc, ...bcc]) {
    const k = low(a.address)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(a.address.trim())
  }
  return out
}
