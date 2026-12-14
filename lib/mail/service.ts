// 메일 탭 서버 쪽 — 연결 · 가져오기(캐시) · 스레드 · 발송 · 첨부. 모든 함수가 userId 를 받고 그 사람 것만 다룬다. 서버 전용.
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser"
import nodemailer from "nodemailer"
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { openSecret, sealSecret } from "./crypto"
import { sanitizeMailHtml } from "./sanitize"
import { buildThreads } from "./thread"
import { mailTransport, type Creds, type Folder, type VerifyResult } from "./transport"
import { forwardSubject, quotedOriginal, replyRecipients, replySubject, replyThreadHeaders, type Addr } from "./compose"
import { splitQuotedHtml, splitQuotedText } from "./quote"
import { defaultMailAddress, shouldFillAccountEmail, type AddressSource } from "./address"
import { mergeListed, nextChunk, remainingOf, withoutDone, type FolderState } from "./sync-plan"

/** 처음 가져오는 범위(최근 며칠 · 폴더마다 최대 몇 통) */
export const FIRST_SYNC_DAYS = 90
export const SYNC_BATCH = 200
/** 한 요청에서 쓰는 시간과 한 번에 받는 통 수 — 서버리스 한 요청(60초)이 넘지 않게, 남은 것은 다음 요청이 잇는다 */
export const SYNC_BUDGET_MS = 20_000
export const SYNC_CHUNK = 10
export const ATTACH_LIMIT = 25 * 1024 * 1024

type SyncState = Partial<Record<Folder, FolderState>>

/**
 * 연결 상태. 연결 해제 뒤에도 MailAccount 행은 주소만 남는다(secretEnc 가 빈 값) — 다음 연결에서 주소를 다시 묻지 않는다.
 * 연결 전 주소 칸: 저장한 주소 > 계정 이메일(시험용 @example.com 은 빼고) > 빈칸
 */
export async function mailStatus(userId: string, accountEmail: string | null) {
  const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true, lastSyncAt: true } })
  if (acc?.secretEnc) return { connected: true as const, address: acc.address, addressSource: "saved" as AddressSource, lastSyncAt: acc.lastSyncAt }
  const d = defaultMailAddress(acc?.address, accountEmail)
  return { connected: false as const, address: d.address, addressSource: d.source }
}

async function credsOf(userId: string): Promise<Creds | null> {
  const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true } })
  return acc?.secretEnc ? { address: acc.address, password: openSecret(acc.secretEnc) } : null
}

export type AccountEmailResult = "filled" | "kept" | "taken"

/**
 * 연결에 성공한 주소를 계정 이메일에도 — 계정 이메일이 비어 있을 때만. 이미 다른 이메일이 있으면 그대로 두고,
 * 같은 이메일을 다른 계정이 쓰고 있으면 건너뛴다(User.email 은 DB 유니크가 아니라 직접 본다. 유니크 오류도 건너뛴다).
 * 이 저장이 실패해도 메일 연결은 그대로 진행한다.
 */
export async function rememberAccountEmail(userId: string, address: string): Promise<AccountEmailResult> {
  try {
    const me = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } })
    if (!me || !shouldFillAccountEmail(me.email)) return "kept"
    const taken = await prisma.user.findFirst({ where: { id: { not: userId }, email: { equals: address, mode: "insensitive" } }, select: { id: true } })
    if (taken) return "taken"
    const r = await prisma.user.updateMany({ where: { id: userId, OR: [{ email: null }, { email: "" }] }, data: { email: address } })
    return r.count ? "filled" : "kept"
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return "taken"
    console.error("[mail] 계정 이메일 저장 건너뜀", e)
    return "kept"
  }
}

/** 붙여 넣은 외부 앱 비밀번호로 IMAP · SMTP 를 시험하고, 되면 암호화해 저장한다. 실패한 주소는 아무 데도 남기지 않는다 */
export async function connectMail(userId: string, address: string, password: string): Promise<VerifyResult & { accountEmail?: AccountEmailResult }> {
  const t = await mailTransport()
  const r = await t.verify({ address, password })
  if (!r.ok) return r
  const secretEnc = sealSecret(password)
  const prev = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true } })
  const changed = !!prev && prev.address.toLowerCase() !== address.toLowerCase()
  // 주소를 바꿔 다시 연결하면 앞 주소의 캐시는 버린다
  if (changed) await prisma.mailMessage.deleteMany({ where: { userId } })
  await prisma.mailAccount.upsert({
    where: { userId },
    create: { userId, address, secretEnc },
    update: { address, secretEnc, connectedAt: new Date(), ...(changed ? { syncState: {}, lastSyncAt: null } : {}) },
  })
  return { ...r, accountEmail: await rememberAccountEmail(userId, address) }
}

/** 연결 해제 — 비밀번호와 가져온 메일 캐시를 지운다. 주소는 남겨 다음 연결에서 다시 묻지 않는다 */
export async function disconnectMail(userId: string) {
  await prisma.$transaction([
    prisma.mailMessage.deleteMany({ where: { userId } }),
    prisma.mailAccount.updateMany({ where: { userId }, data: { secretEnc: "", syncState: {}, lastSyncAt: null } }),
  ])
}

const list = (a: AddressObject | AddressObject[] | undefined): Addr[] =>
  (Array.isArray(a) ? a : a ? [a] : []).flatMap((o) => o.value).filter((v) => v.address).map((v) => ({ name: v.name || null, address: v.address! }))

function refsOf(p: ParsedMail): string[] {
  const r = p.references
  return Array.isArray(r) ? r : r ? r.split(/\s+/).filter(Boolean) : []
}

function toRow(userId: string, folder: Folder, uidValidity: string, uid: number, p: ParsedMail): Prisma.MailMessageCreateManyInput {
  const from = list(p.from)[0]
  return {
    userId,
    folder,
    uidValidity,
    uid,
    messageId: p.messageId ?? null,
    inReplyTo: typeof p.inReplyTo === "string" ? p.inReplyTo : null,
    references: refsOf(p),
    subject: p.subject ?? "",
    fromAddress: from?.address ?? "",
    fromName: from?.name ?? null,
    to: list(p.to) as unknown as Prisma.InputJsonValue,
    cc: list(p.cc) as unknown as Prisma.InputJsonValue,
    date: p.date ?? new Date(),
    text: (p.text ?? "").slice(0, 200_000),
    html: p.html ? sanitizeMailHtml(p.html).slice(0, 400_000) : null,
    attachments: p.attachments.map((a, index) => ({ index, filename: a.filename ?? `첨부 ${index + 1}`, size: a.size, contentType: a.contentType })) as unknown as Prisma.InputJsonValue,
  }
}

/** 받은함 · 보낸함에서 새 메일을 가져와 캐시에 넣는다. 읽음 표시는 바꾸지 않는다(IMAP readonly) */
/**
 * 새 메일을 가져온다 — 폴더마다 받을 UID 를 먼저 보고(가볍다), 원문은 SYNC_CHUNK 통씩 받아 그때마다 상태를 남긴다.
 * budgetMs 를 넘기면 멈추고 remaining(아직 받을 통 수)을 돌려준다 — 화면이 0 이 될 때까지 다시 부른다.
 */
export function syncMail(userId: string, opts: { budgetMs?: number; chunk?: number } = {}): Promise<{ added: number; remaining: number }> {
  // 한 사람의 가져오기는 한 번에 하나 — 화면의 가져오기 · 보낸 뒤 가져오기 · nav 점 확인이 겹치면 같은 원문을 여러 번 받는다
  const prev = syncChains.get(userId) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(() => syncMailOnce(userId, opts))
  const tail = run.catch(() => {})
  syncChains.set(userId, tail)
  void tail.then(() => {
    if (syncChains.get(userId) === tail) syncChains.delete(userId)
  })
  return run
}
const syncChains = new Map<string, Promise<unknown>>()

async function syncMailOnce(userId: string, opts: { budgetMs?: number; chunk?: number }): Promise<{ added: number; remaining: number }> {
  const acc = await prisma.mailAccount.findUnique({ where: { userId } })
  if (!acc?.secretEnc) return { added: 0, remaining: 0 }
  const deadline = Date.now() + (opts.budgetMs ?? SYNC_BUDGET_MS)
  const chunk = opts.chunk ?? SYNC_CHUNK
  const creds = { address: acc.address, password: openSecret(acc.secretEnc) }
  const t = await mailTransport()
  const state = { ...((acc.syncState ?? {}) as SyncState) }
  const save = (done = false) =>
    prisma.mailAccount.update({ where: { userId }, data: { syncState: state as Prisma.InputJsonValue, ...(done ? { lastSyncAt: new Date() } : {}) } })
  const folders = ["INBOX", "SENT"] as Folder[]
  const since = new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000)
  for (const folder of folders) {
    const prev = state[folder]
    let listed = await t.list(creds, folder, prev ? { afterUid: prev.lastUid } : { since })
    if (prev && listed.uidValidity !== prev.uidValidity) listed = await t.list(creds, folder, { since })
    const { state: next, reset } = mergeListed(prev, listed, SYNC_BATCH)
    if (reset) await prisma.mailMessage.deleteMany({ where: { userId, folder } })
    state[folder] = next
  }
  await save()
  let added = 0
  for (const folder of folders) {
    while (Date.now() < deadline) {
      const s = state[folder]!
      const picked = nextChunk(s, chunk)
      if (!picked.length) break
      // 이미 받아 둔 것은 다시 받지 않는다(끊긴 뒤 잇거나 예전 방식으로 받아 둔 것)
      const have = new Set((await prisma.mailMessage.findMany({ where: { userId, folder, uidValidity: s.uidValidity, uid: { in: picked } }, select: { uid: true } })).map((r) => r.uid))
      const uids = picked.filter((u) => !have.has(u))
      if (!uids.length) {
        state[folder] = withoutDone(s, picked)
        continue
      }
      const { messages, tried } = await t.fetchUids(creds, folder, uids, deadline)
      const rows: Prisma.MailMessageCreateManyInput[] = []
      for (const m of messages) rows.push(toRow(userId, folder, s.uidValidity, m.uid, await simpleParser(m.source)))
      if (rows.length) added += (await prisma.mailMessage.createMany({ data: rows, skipDuplicates: true })).count
      // 물어본 UID 는 지워져 없었어도 끝낸 것으로 — 같은 것을 계속 묻지 않게
      state[folder] = withoutDone(s, [...have, ...tried])
      await save()
    }
  }
  const remaining = remainingOf(folders.map((f) => state[f]))
  if (!remaining) await save(true)
  return { added, remaining }
}

const HEAD = { id: true, folder: true, messageId: true, inReplyTo: true, references: true, subject: true, fromAddress: true, fromName: true, to: true, cc: true, date: true } as const

async function threadIndex(userId: string) {
  const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true } })
  if (!acc?.secretEnc) return null
  const rows = await prisma.mailMessage.findMany({ where: { userId }, select: HEAD, orderBy: { date: "asc" } })
  const msgs = rows.map((r) => ({ ...r, to: r.to as unknown as Addr[], cc: r.cc as unknown as Addr[] }))
  // 보낸함 사본과 받은함 사본(나에게도 보낸 메일)은 한 통으로 — 같은 Message-ID 면 보낸함 것을 남긴다
  const seen = new Map<string, (typeof msgs)[number]>()
  const unique = msgs.filter((m) => {
    const k = m.messageId?.toLowerCase()
    if (!k) return true
    const prev = seen.get(k)
    if (!prev) {
      seen.set(k, m)
      return true
    }
    return false
  })
  return { me: acc.address, msgs: unique, map: buildThreads(unique, acc.address) }
}

export interface ThreadSummary {
  id: string
  subject: string
  /** 나를 뺀 상대 이름(없으면 주소) */
  people: string[]
  count: number
  lastAt: string
  lastFromMe: boolean
  preview: string
  hasAttachment: boolean
}

/** 스레드 목록 — 마지막 메일이 최근인 순 */
export async function listThreads(userId: string, q?: string): Promise<ThreadSummary[]> {
  const idx = await threadIndex(userId)
  if (!idx) return []
  const me = idx.me.toLowerCase()
  const groups = new Map<string, typeof idx.msgs>()
  for (const m of idx.msgs) {
    const t = idx.map.get(m.id)!
    groups.set(t, [...(groups.get(t) ?? []), m])
  }
  const lastIds = [...groups.values()].map((g) => g[g.length - 1].id)
  const lasts = await prisma.mailMessage.findMany({ where: { id: { in: lastIds }, userId }, select: { id: true, text: true } })
  const textOf = new Map(lasts.map((l) => [l.id, l.text]))
  const attach = await prisma.mailMessage.findMany({ where: { userId, NOT: { attachments: { equals: [] } } }, select: { id: true } })
  const withAttach = new Set(attach.map((a) => a.id))
  const needle = q?.trim().toLowerCase()
  const out: ThreadSummary[] = []
  for (const [id, g] of groups) {
    const last = g[g.length - 1]
    const people = new Map<string, string>()
    for (const m of g) {
      for (const a of [{ name: m.fromName, address: m.fromAddress }, ...m.to, ...m.cc]) {
        const k = a.address.toLowerCase()
        if (k && k !== me && !people.has(k)) people.set(k, a.name || a.address)
      }
    }
    const s: ThreadSummary = {
      id,
      subject: g[0].subject || "(제목 없음)",
      people: [...people.values()],
      count: g.length,
      lastAt: last.date.toISOString(),
      lastFromMe: last.fromAddress.toLowerCase() === me,
      preview: splitQuotedText(textOf.get(last.id) ?? "").body.replace(/\s+/g, " ").slice(0, 140),
      hasAttachment: g.some((m) => withAttach.has(m.id)),
    }
    if (needle && ![s.subject, s.preview, ...s.people].some((x) => x.toLowerCase().includes(needle))) continue
    out.push(s)
  }
  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
}

/** 이 시간보다 오래 가져오지 않았으면 nav 의 안 읽은 점을 보기 전에 짧게 가져온다 */
const NAV_SYNC_STALE_MS = 2 * 60_000
const NAV_SYNC_BUDGET_MS = 8_000

/**
 * nav 의 메일 안 읽은 점 — 남이 보낸 받은편지함 메일 가운데 가장 최근 날짜. 「본 때」 는 기기에 둔다(lib/chat-mail-side.ts).
 * 첫 가져오기가 끝난 계정만, 마지막 가져오기가 오래됐으면 짧게(8초) 더 가져온 뒤 본다
 */
export async function mailLatestInbox(userId: string): Promise<{ connected: boolean; latestAt: string | null }> {
  const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true, lastSyncAt: true } })
  if (!acc?.secretEnc) return { connected: false, latestAt: null }
  if (acc.lastSyncAt && Date.now() - acc.lastSyncAt.getTime() > NAV_SYNC_STALE_MS) {
    await syncMail(userId, { budgetMs: NAV_SYNC_BUDGET_MS }).catch(() => {})
  }
  const last = await prisma.mailMessage.findFirst({
    where: { userId, folder: "INBOX", NOT: { fromAddress: { equals: acc.address, mode: "insensitive" } } },
    orderBy: { date: "desc" },
    select: { date: true },
  })
  return { connected: true, latestAt: last?.date.toISOString() ?? null }
}

export interface ThreadMessage {
  id: string
  fromMe: boolean
  fromName: string | null
  fromAddress: string
  to: Addr[]
  cc: Addr[]
  date: string
  subject: string
  body: string
  quoted: string
  html: string | null
  htmlQuoted: string | null
  attachments: { index: number; filename: string; size: number; contentType: string }[]
}

/** 한 스레드의 메일 — 시간순. 남의 스레드 id 를 주면 null */
export async function getThread(userId: string, threadId: string): Promise<{ subject: string; me: string; messages: ThreadMessage[] } | null> {
  const idx = await threadIndex(userId)
  if (!idx) return null
  const ids = idx.msgs.filter((m) => idx.map.get(m.id) === threadId).map((m) => m.id)
  if (!ids.length) return null
  const rows = await prisma.mailMessage.findMany({ where: { userId, id: { in: ids } }, orderBy: { date: "asc" } })
  const me = idx.me.toLowerCase()
  return {
    subject: rows[0].subject || "(제목 없음)",
    me: idx.me,
    messages: rows.map((r) => {
      const t = splitQuotedText(r.text)
      const h = r.html ? splitQuotedHtml(r.html) : null
      return {
        id: r.id,
        fromMe: r.fromAddress.toLowerCase() === me,
        fromName: r.fromName,
        fromAddress: r.fromAddress,
        to: r.to as unknown as Addr[],
        cc: r.cc as unknown as Addr[],
        date: r.date.toISOString(),
        subject: r.subject,
        body: t.body,
        quoted: t.quoted,
        html: h ? sanitizeMailHtml(h.body) : null,
        htmlQuoted: h?.quoted ? sanitizeMailHtml(h.quoted) : null,
        attachments: r.attachments as unknown as ThreadMessage["attachments"],
      }
    }),
  }
}

export interface OutgoingFile {
  filename: string
  contentType: string
  content: Buffer
}

export type SendInput =
  /** messageId 를 주면 스레드의 그 메일에, 안 주면 마지막 메일에 회신 */
  | { kind: "reply"; threadId: string; messageId?: string; all: boolean; text: string; files: OutgoingFile[] }
  /** 스레드의 한 통(안 주면 마지막)을 원문 · 첨부째 전달 — 새 줄기로 나간다 */
  | { kind: "forward"; threadId: string; messageId?: string; to: Addr[]; cc: Addr[]; text: string; files: OutgoingFile[] }
  | { kind: "new"; to: Addr[]; cc: Addr[]; subject: string; text: string; files: OutgoingFile[] }

/** 보낸다 — 사용자가 보내기를 눌렀을 때만 부른다. SMTP 로 보내고 보낸편지함에 사본을 넣은 뒤 새로 가져온다 */
export type SendResult = { ok: true; threadId: string | null } | { ok: false; error: string }

/** 보내기 단계별 상한 — SMTP 는 넘으면 실패, 보낸편지함 사본(응답 뒤)은 넘으면 건너뛴다 */
const SMTP_LIMIT_MS = 30_000
const APPEND_LIMIT_MS = 30_000

/** p 가 ms 안에 끝나지 않으면 「label 시간 초과」 로 거절한다(p 자체는 뒤에서 마저 돈다) */
function within<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(`${label} 시간 초과`), { code: "TIMEOUT" })), ms)
    }),
  ])
}

/**
 * 같은 보내기(sendId)를 두 번 보내지 않는다 — 화면이 시간 초과로 「다시 시도」 를 눌러도 이 서버에서 돌고 있거나 끝난 보내기에 붙는다.
 * 실패한 보내기는 지워 다시 시도가 새로 보낸다. 다른 서버 인스턴스는 Message-ID(<omnis-sendId@…>)로 DB 를 본다
 */
const SEND_KEEP_MS = 10 * 60_000
const sends = new Map<string, { at: number; p: Promise<SendResult> }>()

/** 응답 뒤에 할 일을 맡기는 곳 — 라우트는 next/server 의 after, 스크립트 · 시험은 그냥 돌린다 */
export type Defer = (fn: () => Promise<void>) => void

export async function sendMail(userId: string, senderName: string, input: SendInput, sendId?: string, defer?: Defer): Promise<SendResult> {
  if (!sendId) return sendOnce(userId, senderName, input, undefined, defer)
  const now = Date.now()
  for (const [k, v] of sends) if (now - v.at > SEND_KEEP_MS) sends.delete(k)
  const key = `${userId}:${sendId}`
  const prev = sends.get(key)
  if (prev) return prev.p
  const p = sendOnce(userId, senderName, input, sendId, defer).then((r) => {
    if (!r.ok) sends.delete(key)
    return r
  })
  sends.set(key, { at: now, p })
  return p
}

async function sendOnce(userId: string, senderName: string, input: SendInput, sendId?: string, defer?: Defer): Promise<SendResult> {
  const p0 = Date.now()
  const creds = await credsOf(userId)
  if (!creds) return { ok: false, error: "메일이 연결되어 있지 않습니다" }
  const total = input.files.reduce((s, f) => s + f.content.length, 0)
  if (total > ATTACH_LIMIT) return { ok: false, error: "첨부는 합계 25MB 까지입니다" }

  let to: Addr[], cc: Addr[], subject: string, text: string
  let headers: { inReplyTo?: string; references?: string[] } = {}
  let files = input.files
  if (input.kind === "reply" || input.kind === "forward") {
    const thread = await getThread(userId, input.threadId)
    if (!thread) return { ok: false, error: "스레드를 찾을 수 없습니다" }
    const pickId = input.messageId ?? thread.messages[thread.messages.length - 1].id
    if (!thread.messages.some((m) => m.id === pickId)) return { ok: false, error: "스레드에 없는 메일입니다" }
    const row = await prisma.mailMessage.findFirstOrThrow({ where: { id: pickId, userId } })
    const src = { ...row, to: row.to as unknown as Addr[], cc: row.cc as unknown as Addr[] }
    if (input.kind === "reply") {
      ;({ to, cc } = replyRecipients(src, creds.address, input.all))
      subject = replySubject(row.subject)
      headers = replyThreadHeaders(src)
    } else {
      to = input.to
      cc = input.cc
      subject = forwardSubject(row.subject)
      // 원 메일의 첨부도 함께 — 원문을 IMAP 에서 받아 꺼낸다
      let raw: Buffer | null
      try {
        raw = await within((await mailTransport()).source(creds, row.folder as Folder, row.uid), 20_000, "원 메일 받기")
      } catch {
        return { ok: false, error: "원 메일의 첨부를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요" }
      }
      const orig = raw ? (await simpleParser(raw)).attachments.map((a, i) => ({ filename: a.filename ?? `첨부 ${i + 1}`, contentType: a.contentType, content: a.content })) : []
      files = [...orig, ...input.files]
      if (files.reduce((n, f) => n + f.content.length, 0) > ATTACH_LIMIT) return { ok: false, error: "첨부는 합계 25MB 까지입니다" }
    }
    text = `${input.text.trim()}\n\n${quotedOriginal(src)}`
  } else {
    to = input.to
    cc = input.cc
    subject = input.subject
    text = input.text
  }
  if (!to.length) return { ok: false, error: "받는 사람이 없습니다" }

  const msgId = sendId ? `<omnis-${sendId}@${creds.address.split("@")[1] ?? "omnis.local"}>` : undefined
  if (msgId) {
    const done = await prisma.mailMessage.findFirst({ where: { userId, messageId: msgId }, select: { id: true } })
    if (done) return { ok: true, threadId: (await threadIndex(userId))?.map.get(done.id) ?? null }
  }
  const fmt = (a: Addr) => (a.name ? { name: a.name, address: a.address } : a.address)
  const builder = nodemailer.createTransport({ streamTransport: true, buffer: true })
  const built = await builder.sendMail({
    from: { name: senderName, address: creds.address },
    to: to.map(fmt),
    cc: cc.map(fmt),
    subject,
    text,
    ...(msgId ? { messageId: msgId } : {}),
    ...(headers.inReplyTo ? { inReplyTo: headers.inReplyTo, references: headers.references } : {}),
    attachments: files.map((f) => ({ filename: f.filename, contentType: f.contentType, content: f.content })),
  })
  const raw = built.message as Buffer
  const t = await mailTransport()
  // 단계별 걸린 시간 — 내용 · 주소 없이 ms 만 남긴다(멈춘 단계를 찾으려고)
  const t0 = Date.now()
  const lap: string[] = [`prepare ${t0 - p0}ms`]
  const mark = (label: string, from: number) => lap.push(`${label} ${Date.now() - from}ms`)
  try {
    await within(t.send(creds, raw, { from: creds.address, to: [...to, ...cc].map((a) => a.address) }), SMTP_LIMIT_MS, "발송")
    mark("smtp", t0)
  } catch (e) {
    mark("smtp-fail", t0)
    console.info(`[mail:send] ${lap.join(" · ")}`)
    const timeout = (e as { code?: string }).code === "TIMEOUT"
    return {
      ok: false,
      error: timeout
        ? "메일 서버가 응답하지 않아 멈췄습니다. 보낸편지함을 확인한 뒤 다시 시도해 주세요"
        : `보내지 못했습니다 — ${e instanceof Error ? e.message : String(e)}`,
    }
  }
  // 여기부터는 이미 나간 메일 — 화면은 바로 「보냈습니다」. 보낸편지함 사본 · 새로 가져오기는 응답 뒤에(defer) 한다.
  // 2026-12-14 17:03 실측: 보낸 뒤 다시 가져오기가 응답을 110초 붙잡아 화면이 2.2분 돌았다
  const background = async () => {
    const b0 = Date.now()
    const bl: string[] = []
    await within(t.appendSent(creds, raw), APPEND_LIMIT_MS, "보낸편지함 사본").catch((e) => bl.push(`append-fail(${(e as Error).message})`))
    bl.push(`append ${Date.now() - b0}ms`)
    const b1 = Date.now()
    await syncMail(userId).catch((e) => bl.push(`sync-fail(${(e as Error).message})`))
    bl.push(`sync ${Date.now() - b1}ms`)
    console.info(`[mail:send:after] ${bl.join(" · ")}`)
  }
  ;(defer ?? ((fn) => void fn()))(background)
  console.info(`[mail:send] ${lap.join(" · ")}`)
  return { ok: true, threadId: input.kind === "reply" ? input.threadId : null }
}

/** 첨부 하나 — 열 때 IMAP 에서 원문을 받아 그 첨부만 꺼낸다 */
export async function getAttachment(userId: string, messageId: string, index: number): Promise<OutgoingFile | null> {
  const row = await prisma.mailMessage.findFirst({ where: { id: messageId, userId }, select: { folder: true, uid: true } })
  if (!row) return null
  const creds = await credsOf(userId)
  if (!creds) return null
  const src = await (await mailTransport()).source(creds, row.folder as Folder, row.uid)
  if (!src) return null
  const a = (await simpleParser(src)).attachments[index]
  return a ? { filename: a.filename ?? `첨부 ${index + 1}`, contentType: a.contentType, content: a.content } : null
}
