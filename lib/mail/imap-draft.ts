// 메일 임시보관 — 웍스 IMAP 임시보관함(\Draft)에 그대로 둔다. 웍스 웹 · 앱에서도 같은 임시보관 메일이 보이고, DB 표는 없다.
// 옴니스가 다시 열 때 필요한 것(회신 대상 · 인용 · 올린 첨부 id)은 X-Omnis-* 머리에 적는다. 첨부 실물도 MIME 에 넣어 웍스에서 열린다.
// 웍스에서 만든 임시보관 메일도 받는 사람 · 제목 · 본문은 열린다(첨부는 옴니스 파일이 아니라 따라오지 않는다).
// 순수 부분(buildDraftMime · parseDraftMime)은 lib/mail/imap-draft.test.ts 가 본다.
import nodemailer from "nodemailer"
import { simpleParser, type AddressObject } from "mailparser"
import { emptyDraft, formatAddrs, parseAddrList, type ComposeDraft, type DraftKind } from "./compose-draft"

export const DRAFT_LIMIT = 50
const QUOTE_MARK = "-----Original Message-----"
const KINDS: DraftKind[] = ["new", "reply", "all", "forward"]

export interface DraftSummary {
  uid: number
  subject: string
  /** 받는 사람 이름(없으면 주소) */
  to: string[]
  date: string
  preview: string
  attachments: number
}

const addrObjs = (field: string) => {
  const list = parseAddrList(field).map((a) => (a.name ? { name: a.name, address: a.address } : a.address))
  return list.length ? list : undefined
}

type Att = { filename: string; contentType: string; content: Buffer }

/** 초안 → MIME. 숨은참조도 머리에 남긴다(보내지 않는 사본이라 — 다시 열 때 필요하다) */
export async function buildDraftMime(from: { name: string; address: string }, d: ComposeDraft, files: Att[] = []): Promise<Buffer> {
  const headers: Record<string, string> = { "X-Omnis-Kind": d.kind }
  if (d.threadId) headers["X-Omnis-Thread"] = d.threadId
  if (d.messageId) headers["X-Omnis-Reply-Message"] = d.messageId
  if (d.quote.trim()) headers["X-Omnis-Quote"] = "1"
  if (d.serverQuote) headers["X-Omnis-Server-Quote"] = "1"
  if (d.forwardFiles) headers["X-Omnis-Forward-Files"] = String(d.forwardFiles)
  if (d.files.length) headers["X-Omnis-Files"] = d.files.map((f) => f.fileId).join(", ")
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" })
  const info = await t.sendMail({
    from: { name: from.name, address: from.address },
    // 문자열로 넘기면 이름의 괄호를 주석으로 읽어 버린다 — 「김민수 (가나바이오)」 가 「김민수」 가 됐다. 이름 · 주소로 나눠 넘긴다
    to: addrObjs(d.to),
    cc: addrObjs(d.cc),
    bcc: addrObjs(d.bcc),
    subject: d.subject,
    text: d.quote.trim() ? `${d.text.trimEnd()}\n\n${d.quote}` : d.text,
    headers,
    attachments: files.map((f) => ({ filename: f.filename, contentType: f.contentType, content: f.content })),
  })
  return info.message as Buffer
}

const people = (a?: AddressObject | AddressObject[]) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((o) => o.value).filter((v) => v.address).map((v) => ({ name: v.name || null, address: v.address! }))
const header = (h: Map<string, unknown>, k: string) => {
  const v = h.get(k)
  return typeof v === "string" ? v.trim() : v && typeof v === "object" && "text" in v ? String((v as { text: string }).text).trim() : ""
}

/** MIME → 초안 · 첨부 파일 id. 웍스에서 만든 것(머리 없음)은 새 메일로 */
export async function parseDraftMime(raw: Buffer): Promise<{ draft: ComposeDraft; fileIds: string[]; summary: Omit<DraftSummary, "uid"> }> {
  const m = await simpleParser(raw)
  const h = m.headers
  const kind = header(h, "x-omnis-kind") as DraftKind
  const text = (m.text ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "")
  let body = text
  let quote = ""
  if (header(h, "x-omnis-quote") === "1") {
    const at = text.indexOf(QUOTE_MARK)
    if (at >= 0) {
      body = text.slice(0, at).replace(/\n\n$/, "")
      quote = text.slice(at)
    }
  }
  const to = people(m.to)
  const fileIds = header(h, "x-omnis-files").split(/[,\s]+/).filter(Boolean)
  const forward = Number(header(h, "x-omnis-forward-files")) || undefined
  const draft = emptyDraft({
    kind: KINDS.includes(kind) ? kind : "new",
    threadId: header(h, "x-omnis-thread") || undefined,
    messageId: header(h, "x-omnis-reply-message") || undefined,
    to: to.length ? formatAddrs(to) + ", " : "",
    cc: people(m.cc).length ? formatAddrs(people(m.cc)) + ", " : "",
    bcc: people(m.bcc).length ? formatAddrs(people(m.bcc)) + ", " : "",
    subject: m.subject ?? "",
    text: body,
    quote,
    ...(forward ? { forwardFiles: forward } : {}),
    ...(header(h, "x-omnis-server-quote") === "1" ? { serverQuote: true } : {}),
  })
  return {
    draft,
    fileIds,
    summary: {
      subject: m.subject ?? "",
      to: to.map((a) => a.name || a.address),
      date: (m.date ?? new Date()).toISOString(),
      preview: body.replace(/\s+/g, " ").trim().slice(0, 120),
      attachments: fileIds.length || m.attachments.length,
    },
  }
}
