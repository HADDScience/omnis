// 메일 서버와 주고받는 길 — 진짜(웍스 IMAP · SMTP)와 목(lib/mail/mock.ts)이 같은 모양이다. 서버 전용.
// MAIL_TRANSPORT=mock 이면 목을 쓴다(단위 · e2e). 실제 웍스로 시험 접속 · 발송하지 않는다.
import { ImapFlow } from "imapflow"
import nodemailer from "nodemailer"

export const WORKS = {
  imap: { host: "imap.worksmobile.com", port: 993, secure: true },
  smtp: { host: "smtp.worksmobile.com", port: 587, secure: false },
  folders: { INBOX: "INBOX", SENT: "Sent Messages" },
} as const

export type Folder = keyof typeof WORKS.folders

export interface Creds {
  address: string
  password: string
}

export type VerifyResult = { ok: true } | { ok: false; reason: "auth" | "imap-off" | "network"; detail: string }

export interface FetchedMessage {
  uid: number
  source: Buffer
}

export interface MailTransport {
  /** IMAP 로그인 + SMTP 로그인을 시험한다 */
  verify(c: Creds): Promise<VerifyResult>
  /** 폴더에서 lastUid 다음부터(없으면 since 이후) 가져온다. 최근 것부터 limit 개. 읽음 표시는 바꾸지 않는다 */
  fetch(c: Creds, folder: Folder, opts: { uidValidity?: string; lastUid?: number; since: Date; limit: number }): Promise<{ uidValidity: string; messages: FetchedMessage[] }>
  /** 한 통의 원문(첨부를 열 때) */
  source(c: Creds, folder: Folder, uid: number): Promise<Buffer | null>
  /** SMTP 로 보낸다 */
  send(c: Creds, raw: Buffer, envelope: { from: string; to: string[] }): Promise<void>
  /** 보낸편지함에 사본을 넣는다 */
  appendSent(c: Creds, raw: Buffer): Promise<void>
}

/** IMAP · SMTP 오류를 사람이 고칠 수 있는 이유로 */
export function classifyError(e: unknown): Exclude<VerifyResult, { ok: true }> {
  const err = e as { code?: string; authenticationFailed?: boolean; responseText?: string; response?: string; message?: string }
  const text = [err.responseText, err.response, err.message].filter(Boolean).join(" ")
  if (/imap|pop3/i.test(text) && /(disabled|not (allowed|enabled)|사용(하지|할 수)|허용)/i.test(text)) return { ok: false, reason: "imap-off", detail: text }
  if (err.authenticationFailed || /AUTHENTICATIONFAILED|authentication failed|invalid credentials|535|LOGIN failed/i.test(text)) return { ok: false, reason: "auth", detail: text }
  if (["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ESOCKET", "ECONNECTION"].includes(err.code ?? "")) return { ok: false, reason: "network", detail: text || err.code! }
  return { ok: false, reason: "network", detail: text || String(e) }
}

function imap(c: Creds) {
  return new ImapFlow({ ...WORKS.imap, auth: { user: c.address, pass: c.password }, logger: false, socketTimeout: 30_000 })
}

function smtp(c: Creds) {
  return nodemailer.createTransport({ ...WORKS.smtp, requireTLS: true, auth: { user: c.address, pass: c.password }, connectionTimeout: 20_000 })
}

export const worksTransport: MailTransport = {
  async verify(c) {
    const client = imap(c)
    try {
      await client.connect()
      await client.logout()
    } catch (e) {
      return classifyError(e)
    }
    try {
      await smtp(c).verify()
    } catch (e) {
      const r = classifyError(e)
      return { ...r, detail: `SMTP: ${r.detail}` }
    }
    return { ok: true }
  },

  async fetch(c, folder, opts) {
    const client = imap(c)
    await client.connect()
    try {
      const box = await client.mailboxOpen(WORKS.folders[folder], { readOnly: true })
      const uidValidity = String(box.uidValidity)
      const fresh = opts.uidValidity !== uidValidity || !opts.lastUid
      const uids = fresh
        ? ((await client.search({ since: opts.since }, { uid: true })) || [])
        : ((await client.search({ uid: `${opts.lastUid! + 1}:*` }, { uid: true })) || []).filter((u) => u > opts.lastUid!)
      const pick = uids.sort((a, b) => a - b).slice(-opts.limit)
      const messages: FetchedMessage[] = []
      if (pick.length) {
        for await (const m of client.fetch(pick.join(","), { uid: true, source: true }, { uid: true })) {
          if (m.source) messages.push({ uid: m.uid, source: m.source })
        }
      }
      return { uidValidity, messages }
    } finally {
      await client.logout().catch(() => {})
    }
  },

  async source(c, folder, uid) {
    const client = imap(c)
    await client.connect()
    try {
      await client.mailboxOpen(WORKS.folders[folder], { readOnly: true })
      const m = await client.fetchOne(String(uid), { source: true }, { uid: true })
      return m && m.source ? m.source : null
    } finally {
      await client.logout().catch(() => {})
    }
  },

  async send(c, raw, envelope) {
    await smtp(c).sendMail({ envelope, raw })
  },

  async appendSent(c, raw) {
    const client = imap(c)
    await client.connect()
    try {
      await client.append(WORKS.folders.SENT, raw, ["\\Seen"])
    } finally {
      await client.logout().catch(() => {})
    }
  },
}

export async function mailTransport(): Promise<MailTransport> {
  if (process.env.MAIL_TRANSPORT === "mock") return (await import("./mock")).mockTransport
  return worksTransport
}
