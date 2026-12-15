// 메일 서버와 주고받는 길 — 진짜(웍스 IMAP · SMTP)와 목(lib/mail/mock.ts)이 같은 모양이다. 서버 전용.
// MAIL_TRANSPORT=mock 이면 목을 쓴다(단위 · e2e). 실제 웍스로 시험 접속 · 발송하지 않는다.
import { ImapFlow } from "imapflow"
import nodemailer from "nodemailer"
import { chunks, FLAGS_CHUNK, uidRanges } from "./flags"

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
  /** 웍스의 읽음(\Seen) — 원문과 함께 FLAGS 로 받는다 */
  seen?: boolean
}

/** FLAGS 만 읽은 결과 — 서버가 답한 UID 만 */
export interface FlagsResult {
  seen: number[]
  unseen: number[]
  /** HIGHESTMODSEQ(CONDSTORE 가 될 때만) */
  modseq: string | null
  /** 이번 읽기를 CONDSTORE(changedSince)로 했는가 */
  condstore: boolean
}

export interface MailTransport {
  /** IMAP 로그인 + SMTP 로그인을 시험한다 */
  verify(c: Creds): Promise<VerifyResult>
  /** 폴더의 UID 목록 — afterUid 가 있으면 그 뒤만, 아니면 since 이후. 원문은 받지 않는다(가볍다) */
  list(c: Creds, folder: Folder, q: { since?: Date; afterUid?: number }): Promise<{ uidValidity: string; uids: number[] }>
  /**
   * 고른 UID 의 원문을 한 통씩 받는다(한 연결). deadline 을 넘기면 그 자리에서 멈춘다 — tried 는 물어본 UID(지워져 없는 것 포함).
   * 읽음 표시는 바꾸지 않는다
   */
  fetchUids(c: Creds, folder: Folder, uids: number[], deadline?: number): Promise<{ messages: FetchedMessage[]; tried: number[] }>
  /**
   * 한 번 로그인해 fn 안의 목록 · 원문 받기를 같은 연결로 한다 — 가져오기 한 요청이 폴더마다 · 열 통마다 새로 로그인하지 않게.
   * 원문은 고른 UID 를 한 FETCH 명령으로 받는다
   */
  session<T>(c: Creds, fn: (s: MailSession) => Promise<T>): Promise<T>
  /** 한 통의 원문(첨부를 열 때) */
  source(c: Creds, folder: Folder, uid: number): Promise<Buffer | null>
  /** SMTP 로 보낸다 */
  send(c: Creds, raw: Buffer, envelope: { from: string; to: string[] }): Promise<void>
  /** 보낸편지함에 사본을 넣는다 */
  appendSent(c: Creds, raw: Buffer): Promise<void>
  /** 임시보관함의 최근 limit 통(UID 큰 것부터) — 웍스와 같은 임시보관함을 쓴다(lib/mail/imap-draft.ts) */
  drafts(c: Creds, limit: number): Promise<FetchedMessage[]>
  /** 임시보관함 한 통 */
  draftSource(c: Creds, uid: number): Promise<Buffer | null>
  /** 임시보관함에 넣는다(\Draft) — replaceUid 가 있으면 넣은 뒤 그 통을 지운다. 넣은 통의 UID(서버가 알려 주지 않으면 null) */
  appendDraft(c: Creds, raw: Buffer, replaceUid?: number): Promise<number | null>
  /** 임시보관함에서 지운다(\Deleted + EXPUNGE) */
  deleteDraft(c: Creds, uid: number): Promise<void>
}

export interface MailSession {
  list(folder: Folder, q: { since?: Date; afterUid?: number }): Promise<{ uidValidity: string; uids: number[] }>
  fetchUids(folder: Folder, uids: number[]): Promise<{ messages: FetchedMessage[]; tried: number[] }>
  /**
   * 원문 없이 FLAGS 만 — uids 를 주면 그 UID, changedSince 를 주고 서버가 CONDSTORE 를 하면 그 뒤에 바뀐 것, 아니면 since 이후 전부
   */
  flags(folder: Folder, q: { uids?: number[]; since?: Date; changedSince?: string }): Promise<FlagsResult>
  /** 읽음 표시를 바꾼다(STORE +FLAGS / -FLAGS \Seen) — 폴더를 쓰기로 연다 */
  store(folder: Folder, uids: number[], seen: boolean): Promise<void>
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
  return nodemailer.createTransport({ ...WORKS.smtp, requireTLS: true, auth: { user: c.address, pass: c.password }, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 30_000 })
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

  async list(c, folder, q) {
    const client = imap(c)
    await client.connect()
    try {
      const box = await client.mailboxOpen(WORKS.folders[folder], { readOnly: true })
      const uids =
        q.afterUid !== undefined
          ? ((await client.search({ uid: `${q.afterUid + 1}:*` }, { uid: true })) || []).filter((u) => u > q.afterUid!)
          : (await client.search(q.since ? { since: q.since } : { all: true }, { uid: true })) || []
      return { uidValidity: String(box.uidValidity), uids }
    } finally {
      await client.logout().catch(() => {})
    }
  },

  async fetchUids(c, folder, uids, deadline) {
    if (!uids.length) return { messages: [], tried: [] }
    const client = imap(c)
    await client.connect()
    const messages: FetchedMessage[] = []
    const tried: number[] = []
    try {
      await client.mailboxOpen(WORKS.folders[folder], { readOnly: true })
      for (const uid of uids) {
        if (deadline && tried.length && Date.now() > deadline) break
        const m = await client.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true })
        tried.push(uid)
        if (m && m.source) messages.push({ uid, source: m.source, seen: !!m.flags?.has("\\Seen") })
      }
      return { messages, tried }
    } finally {
      await client.logout().catch(() => {})
    }
  },

  async session(c, fn) {
    const client = imap(c)
    await client.connect()
    // 지금 열린 폴더 — 같은 폴더를 다시 열지 않는다. 읽기만 할 때는 EXAMINE(readOnly), 읽음을 바꿀 때만 SELECT 로 다시 연다
    let open: { folder: Folder; uidValidity: string; readOnly: boolean; modseq: string | null; noModseq: boolean } | null = null
    const select = async (folder: Folder, write = false) => {
      if (open?.folder !== folder || (write && open.readOnly)) {
        const box = await client.mailboxOpen(WORKS.folders[folder], { readOnly: !write })
        open = { folder, uidValidity: String(box.uidValidity), readOnly: !write, modseq: box.highestModseq ? box.highestModseq.toString() : null, noModseq: !!box.noModseq }
      }
      return open
    }
    try {
      return await fn({
        async list(folder, q) {
          const box = await select(folder)
          const uids =
            q.afterUid !== undefined
              ? ((await client.search({ uid: `${q.afterUid + 1}:*` }, { uid: true })) || []).filter((u) => u > q.afterUid!)
              : (await client.search(q.since ? { since: q.since } : { all: true }, { uid: true })) || []
          return { uidValidity: box.uidValidity, uids }
        },
        async fetchUids(folder, uids) {
          if (!uids.length) return { messages: [], tried: [] }
          await select(folder)
          const messages: FetchedMessage[] = []
          for await (const m of client.fetch(uids.join(","), { uid: true, source: true, flags: true }, { uid: true })) {
            if (m.source) messages.push({ uid: m.uid, source: m.source, seen: !!m.flags?.has("\\Seen") })
          }
          return { messages, tried: uids }
        },
        async flags(folder, q) {
          const box = await select(folder)
          const condstore = !!q.changedSince && client.enabled.has("CONDSTORE") && !!box.modseq && !box.noModseq
          const seen: number[] = []
          const unseen: number[] = []
          const read = async (range: string, changedSince?: bigint) => {
            for await (const m of client.fetch(range, { uid: true, flags: true }, { uid: true, ...(changedSince ? { changedSince } : {}) })) {
              ;(m.flags?.has("\\Seen") ? seen : unseen).push(m.uid)
            }
          }
          if (condstore) await read("1:*", BigInt(q.changedSince!))
          else {
            const uids = q.uids ?? ((await client.search(q.since ? { since: q.since } : { all: true }, { uid: true })) || [])
            for (const part of chunks(uids, FLAGS_CHUNK)) await read(uidRanges(part))
          }
          return { seen, unseen, modseq: box.modseq, condstore }
        },
        async store(folder, uids, seen) {
          if (!uids.length) return
          await select(folder, true)
          for (const part of chunks(uids, FLAGS_CHUNK)) {
            const ok = seen
              ? await client.messageFlagsAdd(uidRanges(part), ["\\Seen"], { uid: true, silent: true })
              : await client.messageFlagsRemove(uidRanges(part), ["\\Seen"], { uid: true, silent: true })
            if (!ok) throw new Error("STORE 가 거절됐습니다")
          }
        },
      })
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
  drafts: (c, limit) =>
    withImap(c, async (client) => {
      await client.mailboxOpen(await draftsPath(client, c.address), { readOnly: true })
      const uids = ((await client.search({ all: true }, { uid: true })) || []).sort((a, b) => b - a).slice(0, limit)
      const out: FetchedMessage[] = []
      if (!uids.length) return out
      for await (const m of client.fetch(uids.join(","), { uid: true, source: true }, { uid: true })) if (m.source) out.push({ uid: m.uid, source: m.source })
      return out.sort((a, b) => b.uid - a.uid)
    }),
  draftSource: (c, uid) =>
    withImap(c, async (client) => {
      await client.mailboxOpen(await draftsPath(client, c.address), { readOnly: true })
      const m = await client.fetchOne(String(uid), { source: true }, { uid: true })
      return m && m.source ? m.source : null
    }),
  appendDraft: (c, raw, replaceUid) =>
    withImap(c, async (client) => {
      const path = await draftsPath(client, c.address)
      const r = await client.append(path, raw, ["\\Draft", "\\Seen"])
      if (replaceUid) {
        await client.mailboxOpen(path)
        await client.messageDelete(String(replaceUid), { uid: true })
      }
      return r && typeof r === "object" && r.uid ? Number(r.uid) : null
    }),
  deleteDraft: (c, uid) =>
    withImap(c, async (client) => {
      await client.mailboxOpen(await draftsPath(client, c.address))
      await client.messageDelete(String(uid), { uid: true })
    }),
}

/** 임시보관함 경로 — SPECIAL-USE \Drafts 를 먼저, 없으면 흔한 이름. 주소마다 한 번 찾아 둔다 */
const draftsPaths = new Map<string, string>()
async function draftsPath(client: ImapFlow, address: string): Promise<string> {
  const known = draftsPaths.get(address)
  if (known) return known
  const boxes = await client.list()
  const hit =
    boxes.find((b) => b.specialUse === "\\Drafts") ??
    boxes.find((b) => /^(drafts|draft|임시보관함|임시 보관함)$/i.test(b.name)) ??
    boxes.find((b) => /^drafts$/i.test(b.path.split(b.delimiter || "/").pop() ?? ""))
  if (!hit) throw new Error("임시보관함을 찾지 못했습니다")
  draftsPaths.set(address, hit.path)
  return hit.path
}

async function withImap<T>(c: Creds, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = imap(c)
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.logout().catch(() => {})
  }
}


export async function mailTransport(): Promise<MailTransport> {
  if (process.env.MAIL_TRANSPORT === "mock") return (await import("./mock")).mockTransport
  return worksTransport
}
