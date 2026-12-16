// 메일 탭 서버 쪽 — 연결 · 가져오기(캐시) · 스레드 · 발송 · 첨부. 모든 함수가 userId 를 받고 그 사람 것만 다룬다. 서버 전용.
import type { AddressObject, ParsedMail } from "mailparser"
import { parseMail } from "./parse"
import nodemailer from "nodemailer"
import { prisma } from "@/lib/db"
import { apiUrl } from "@/lib/base-path"
import type { Prisma } from "@/generated/prisma/client"
import { openSecret, sealSecret } from "./crypto"
import { sanitizeMailHtml } from "./sanitize"
import { buildThreads } from "./thread"
import { mailTransport, type Creds, type Folder, type MailSession, type VerifyResult } from "./transport"
import { envelopeRecipients, outgoingParts, type Addr } from "./compose"
import { splitQuotedHtml, splitQuotedText } from "./quote"
import { attachmentMeta, dropDeadCid, needsReparse, resolveInlineImages, type StoredAttachment } from "./inline-images"
import { defaultMailAddress, shouldFillAccountEmail, type AddressSource } from "./address"
import { FILL_VERSION, fillGaps, mergeListed, nextChunk, remainingOf, withoutDone, type FolderState } from "./sync-plan"
import { dropStored, FLAGS_RECENT_DAYS, FLAGS_VERSION, flagsPlan, queueStore, seenDiff } from "./flags"

/**
 * 처음 가져오는 범위 — 최근 90일 전부. 폴더마다 상한은 상태(JSON)가 커지지 않게 두는 안전판이다.
 * 200 으로 두었을 때 하루 30통 남짓 오는 받은편지함은 최근 일주일만 받고 그 앞을 건너뛰었다(2026-12-15, 웍스 30일 862통)
 */
export const FIRST_SYNC_DAYS = 90
export const SYNC_BATCH = 5000
/**
 * 한 요청에서 쓰는 시간과 한 번에 받는 통 수 — 남은 것은 다음 요청이 잇는다.
 * 요청마다 화면이 목록을 다시 그리므로 짧게 둔다(2026-12-15 실측: 20초로 두었을 때 첫 가져오기에서 목록이 21초마다 한 번 바뀌었다)
 */
export const SYNC_BUDGET_MS = 8_000
export const SYNC_CHUNK = 20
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

export async function credsOf(userId: string): Promise<Creds | null> {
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

function toRow(userId: string, folder: Folder, uidValidity: string, uid: number, p: ParsedMail, seen: boolean): Prisma.MailMessageCreateManyInput {
  const from = list(p.from)[0]
  return {
    userId,
    folder,
    uidValidity,
    uid,
    seen,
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
    attachments: attachmentMeta(p.attachments) as unknown as Prisma.InputJsonValue,
  }
}

/**
 * 새 메일을 가져온다 — 폴더마다 받을 UID 를 먼저 보고(가볍다), 원문은 SYNC_CHUNK 통씩 받아 그때마다 상태를 남긴다.
 * budgetMs 를 넘기면 멈추고 remaining(아직 받을 통 수)을 돌려준다 — 화면이 0 이 될 때까지 다시 부른다.
 * 원문은 BODY.PEEK 로 받아 웍스의 읽음을 바꾸지 않는다. 받은함의 읽음(FLAGS)은 같은 연결에서 맞춘다(syncFlags)
 * 글마다 처리의 메일 원천(dry)은 여기서 건다 — 메일 탭 · nav 점 · 보낸 뒤 · 옴니스 메일 도구 어느 길로 가져와도 새 메일을 본다
 */
export function syncMail(userId: string, opts: { budgetMs?: number; chunk?: number } = {}): Promise<{ added: number; remaining: number; flagged: number }> {
  return inChain(userId, async () => {
    const { withMailCollect } = await import("@/lib/objects/collect/mail")
    return withMailCollect(userId, () => syncMailOnce(userId, opts))
  })
}

/**
 * 한 사람의 IMAP 일은 한 번에 하나 — 화면의 가져오기 · 보낸 뒤 가져오기 · nav 점 확인 · 읽음 남기기가 겹치면
 * 같은 원문을 여러 번 받거나, 서로의 상태(syncState)를 덮는다
 */
function inChain<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = syncChains.get(userId) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  const tail = run.catch(() => {})
  syncChains.set(userId, tail)
  void tail.then(() => {
    if (syncChains.get(userId) === tail) syncChains.delete(userId)
  })
  return run
}
const syncChains = new Map<string, Promise<unknown>>()

/**
 * 옴니스에서 방금 읽음을 바꾼 메일 — 웍스에 STORE 가 닿기 전에 돈 가져오기가 서버 값(옛 값)으로 되돌리지 않게 잠깐 건너뛴다.
 * 이 서버 인스턴스 안에서만 본다(다른 인스턴스의 가져오기와 겹치는 일은 드물고, 다음 맞추기가 바로잡는다)
 */
const LOCAL_SEEN_HOLD_MS = 2 * 60_000
const localSeen = new Map<string, number>()
const heldUids = (userId: string) => {
  const now = Date.now()
  const out: number[] = []
  for (const [k, at] of localSeen) {
    if (now - at > LOCAL_SEEN_HOLD_MS) localSeen.delete(k)
    else if (k.startsWith(`${userId}:`)) out.push(Number(k.slice(userId.length + 1)))
  }
  return out
}

/**
 * 받은함의 읽음을 웍스와 맞춘다 — 원문은 받지 않고 FLAGS 만.
 * 1) 지난번 웍스에 남기지 못한 읽음 바꿈(storeQueue)을 다시 남긴다
 * 2) 처음 한 번은 캐시 전부, 그 뒤엔 1분에 한 번 — CONDSTORE 가 되면 바뀐 것만, 아니면 최근 FLAGS_RECENT_DAYS 일
 * 바뀐 상태를 돌려준다(그대로면 null)
 */
async function syncFlags(userId: string, imap: MailSession, s: FolderState): Promise<{ state: FolderState; flipped: number; asked: number } | null> {
  let next = s
  if (s.storeQueue?.length) {
    const done: { uid: number; seen: boolean }[] = []
    for (const seen of [true, false]) {
      const uids = s.storeQueue.filter((q) => q.seen === seen).map((q) => q.uid)
      if (!uids.length) continue
      try {
        await imap.store("INBOX", uids, seen)
        done.push(...uids.map((uid) => ({ uid, seen })))
      } catch (e) {
        console.warn(`[mail:seen] 다시 남기기 실패 · ${uids.length}통 — 다음 가져오기에서 또`, (e as Error).message)
      }
    }
    next = dropStored(next, done)
  }
  const now = Date.now()
  const plan = flagsPlan(next, now)
  if (!plan) return next === s ? null : { state: next, flipped: 0, asked: 0 }
  const since = new Date(now - FLAGS_RECENT_DAYS * 86_400_000)
  const where = { userId, folder: "INBOX", uidValidity: next.uidValidity }
  // 처음엔 캐시에 있는 UID 전부를 묻는다(받은 적 없는 메일은 물을 까닭이 없다)
  const cachedAll = plan === "full" ? await prisma.mailMessage.findMany({ where, select: { uid: true, seen: true } }) : null
  const r =
    plan === "full"
      ? cachedAll!.length
        ? await imap.flags("INBOX", { uids: cachedAll!.map((c) => c.uid) })
        : { seen: [], unseen: [], modseq: null, condstore: false }
      : await imap.flags("INBOX", plan === "changed" ? { changedSince: next.modseq, since } : { since })
  const asked = [...r.seen, ...r.unseen]
  const cached = cachedAll ?? (asked.length ? await prisma.mailMessage.findMany({ where: { ...where, uid: { in: asked } }, select: { uid: true, seen: true } }) : [])
  const skip = [...(next.storeQueue ?? []).map((q) => q.uid), ...heldUids(userId)]
  const { toSeen, toUnseen } = seenDiff(cached, r, skip)
  if (toSeen.length) await prisma.mailMessage.updateMany({ where: { ...where, uid: { in: toSeen } }, data: { seen: true } })
  if (toUnseen.length) await prisma.mailMessage.updateMany({ where: { ...where, uid: { in: toUnseen } }, data: { seen: false } })
  next = { ...next, flagsFull: FLAGS_VERSION, flagsAt: now }
  if (r.modseq) next.modseq = r.modseq
  else delete next.modseq
  return { state: next, flipped: toSeen.length + toUnseen.length, asked: asked.length }
}

/**
 * 읽음 표시 — 옴니스 캐시를 바로 바꾸고(화면은 기다리지 않는다), 웍스에는 응답 뒤에(defer) STORE 한다.
 * 받은함 메일만 바꾼다. 웍스에 남기지 못하면 storeQueue 에 두고 다음 가져오기가 다시 남긴다.
 * threadId 를 주면 그 스레드의 받은함 메일 전부, messageIds 를 주면 그 메일만. 남의 메일 id 는 무시한다
 */
export async function setMailSeen(userId: string, target: { threadId: string } | { messageIds: string[] }, seen: boolean, defer?: Defer): Promise<{ changed: number } | null> {
  let ids: string[]
  if ("threadId" in target) {
    const idx = await threadIndex(userId)
    if (!idx) return null
    ids = idx.msgs.filter((m) => idx.map.get(m.id) === target.threadId).map((m) => m.id)
    if (!ids.length) return null
  } else ids = target.messageIds.slice(0, 500)
  const rows = await prisma.mailMessage.findMany({ where: { userId, id: { in: ids }, folder: "INBOX", seen: !seen }, select: { id: true, uid: true } })
  if (!rows.length) return { changed: 0 }
  await prisma.mailMessage.updateMany({ where: { userId, id: { in: rows.map((r) => r.id) } }, data: { seen } })
  const now = Date.now()
  for (const r of rows) localSeen.set(`${userId}:${r.uid}`, now)
  const uids = rows.map((r) => r.uid)
  ;(defer ?? ((fn) => void fn()))(() => inChain(userId, () => pushSeen(userId, uids, seen)).catch(() => {}))
  return { changed: rows.length }
}

/** 웍스에 읽음을 남긴다 — 실패하면 storeQueue 에 둔다(다음 가져오기의 syncFlags 가 다시) */
async function pushSeen(userId: string, uids: number[], seen: boolean) {
  const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true, syncState: true } })
  if (!acc?.secretEnc) return
  const t0 = Date.now()
  // 웍스에 닿았거나 storeQueue 에 들어가면 잠깐 건너뛰기(localSeen)는 더 필요 없다 — 다음 맞추기가 바로 이 값을 본다
  const release = () => uids.forEach((u) => localSeen.delete(`${userId}:${u}`))
  try {
    const t = await mailTransport()
    await t.session({ address: acc.address, password: openSecret(acc.secretEnc) }, (s) => s.store("INBOX", uids, seen))
    release()
    console.info(`[mail:seen] ${seen ? "+" : "-"}Seen ${uids.length}통 · ${Date.now() - t0}ms`)
  } catch (e) {
    const state = { ...((acc.syncState ?? {}) as SyncState) }
    if (state.INBOX) {
      state.INBOX = queueStore(state.INBOX, uids, seen)
      await prisma.mailAccount.updateMany({ where: { userId, secretEnc: acc.secretEnc }, data: { syncState: state as Prisma.InputJsonValue } })
      release()
    }
    console.warn(`[mail:seen] ${seen ? "+" : "-"}Seen ${uids.length}통 실패 · ${Date.now() - t0}ms — 다음 가져오기에서 다시`, (e as Error).message)
  }
}

async function syncMailOnce(userId: string, opts: { budgetMs?: number; chunk?: number }): Promise<{ added: number; remaining: number; flagged: number }> {
  const s0 = Date.now()
  const acc = await prisma.mailAccount.findUnique({ where: { userId } })
  if (!acc?.secretEnc) return { added: 0, remaining: 0, flagged: 0 }
  const deadline = s0 + (opts.budgetMs ?? SYNC_BUDGET_MS)
  const chunk = opts.chunk ?? SYNC_CHUNK
  const creds = { address: acc.address, password: openSecret(acc.secretEnc) }
  const t = await mailTransport()
  const state = { ...((acc.syncState ?? {}) as SyncState) }
  // 같은 연결일 때만 상태를 쓴다 — 받는 사이 끊거나 다시 연결했으면 그쪽이 비운 상태를 덮지 않는다
  const save = (done = false) =>
    prisma.mailAccount.updateMany({ where: { userId, secretEnc: acc.secretEnc }, data: { syncState: state as Prisma.InputJsonValue, ...(done ? { lastSyncAt: new Date() } : {}) } })
  const folders = ["INBOX", "SENT"] as Folder[]
  const since = new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000)
  // 단계별 걸린 시간 · 통 수 · 바이트 — 내용 · 주소 없이(어디서 느린지 운영 로그로 보려고)
  const m = { login: 0, list: 0, flags: 0, fetch: 0, parse: 0, db: Date.now() - s0, n: 0, bytes: 0, flipped: 0, asked: 0 }
  let added = 0
  const c0 = Date.now()
  // 한 요청은 로그인 한 번 — 목록(두 폴더)과 원문 받기를 같은 연결로
  await t.session(creds, async (imap) => {
    m.login = Date.now() - c0
    let a = Date.now()
    const listed = new Map<Folder, { uidValidity: string; uids: number[] }>()
    // 빈 UID 메우기가 필요한 폴더 — 90일 목록 전체를 한 번 더 본다(SEARCH 한 번, 원문은 받지 않는다)
    const full = new Map<Folder, number[]>()
    for (const folder of folders) {
      const prev = state[folder]
      let l = await imap.list(folder, prev ? { afterUid: prev.lastUid } : { since })
      if (prev && l.uidValidity !== prev.uidValidity) l = await imap.list(folder, { since })
      else if (prev && prev.filled !== FILL_VERSION) full.set(folder, (await imap.list(folder, { since })).uids)
      listed.set(folder, l)
    }
    m.list = Date.now() - a
    a = Date.now()
    let changed = false
    for (const folder of folders) {
      const prev = state[folder]
      const { state: merged, reset } = mergeListed(prev, listed.get(folder)!, SYNC_BATCH)
      if (reset) await prisma.mailMessage.deleteMany({ where: { userId, folder } })
      let next: FolderState = !prev || reset ? { ...merged, filled: FILL_VERSION } : merged
      const all = full.get(folder)
      if (all) {
        // 상한 · 끊기 경합으로 건너뛴 것 — 서버에 있는데 캐시에 없는 UID 를 받을 목록에 더한다
        const have = await prisma.mailMessage.findMany({ where: { userId, folder, uidValidity: next.uidValidity }, select: { uid: true } })
        next = fillGaps(next, all, have.map((r) => r.uid))
        console.info(`[mail:sync] fill ${folder} · 서버 ${all.length}통 · 캐시 ${have.length}통 · 받을 ${next.pending?.length ?? 0}통`)
      }
      if (reset || JSON.stringify(prev) !== JSON.stringify(next)) changed = true
      state[folder] = next
    }
    // 받은함 읽음 맞추기 — 같은 연결로 FLAGS 만(원문 없음)
    a = Date.now()
    const f = state.INBOX ? await syncFlags(userId, imap, state.INBOX) : null
    if (f) {
      state.INBOX = f.state
      m.flipped = f.flipped
      m.asked = f.asked
      changed = true
    }
    m.flags = Date.now() - a
    a = Date.now()
    // 새 메일이 없으면 상태를 다시 쓰지 않는다(DB 왕복 하나 덜)
    if (changed) await save()
    m.db += Date.now() - a
    // 폴더를 번갈아 한 묶음씩 — 한쪽에 오래 받을 것이 쌓여도(빈 UID 메우기) 다른 쪽 새 메일이 밀리지 않게
    const queue = [...folders]
    while (queue.length && Date.now() < deadline) {
      const folder = queue.shift()!
      const s = state[folder]!
      const picked = nextChunk(s, chunk)
      if (!picked.length) continue
      queue.push(folder)
      a = Date.now()
      // 이미 받아 둔 것은 다시 받지 않는다(끊긴 뒤 잇거나 예전 방식으로 받아 둔 것)
      const have = new Set((await prisma.mailMessage.findMany({ where: { userId, folder, uidValidity: s.uidValidity, uid: { in: picked } }, select: { uid: true } })).map((r) => r.uid))
      m.db += Date.now() - a
      const uids = picked.filter((u) => !have.has(u))
      if (!uids.length) {
        state[folder] = withoutDone(s, picked)
        continue
      }
      a = Date.now()
      const { messages, tried } = await imap.fetchUids(folder, uids)
      m.fetch += Date.now() - a
      a = Date.now()
      const rows: Prisma.MailMessageCreateManyInput[] = []
      for (const msg of messages) {
        m.n++
        m.bytes += msg.source.length
        rows.push(toRow(userId, folder, s.uidValidity, msg.uid, await parseMail(msg.source), msg.seen ?? folder === "SENT"))
      }
      m.parse += Date.now() - a
      a = Date.now()
      // 받는 사이 연결을 끊었으면 넣지 않는다(끊기에서 지운 캐시가 다시 생기지 않게)
      const still = await prisma.mailAccount.findFirst({ where: { userId, secretEnc: acc.secretEnc }, select: { userId: true } })
      if (!still) return
      if (rows.length) added += (await prisma.mailMessage.createMany({ data: rows, skipDuplicates: true })).count
      // 물어본 UID 는 지워져 없었어도 끝낸 것으로 — 같은 것을 계속 묻지 않게
      state[folder] = withoutDone(s, [...have, ...tried])
      await save()
      m.db += Date.now() - a
    }
  })
  const remaining = remainingOf(folders.map((f) => state[f]))
  const a = Date.now()
  if (!remaining && (added || !acc.lastSyncAt || Date.now() - acc.lastSyncAt.getTime() > 60_000)) await save(true)
  m.db += Date.now() - a
  console.info(
    `[mail:sync] total ${Date.now() - s0}ms · login ${m.login}ms · list ${m.list}ms · flags ${m.flags}ms(${m.asked}통 물음 · ${m.flipped}통 바뀜) · fetch ${m.fetch}ms · parse ${m.parse}ms · db ${m.db}ms · ${m.n}통 ${Math.round(m.bytes / 1024)}KB · 남은 ${remaining}`,
  )
  // flagged — 웍스에서 읽음이 바뀌어 캐시를 고친 수(화면은 0 이 아니면 목록을 다시 읽는다)
  return { added, remaining, flagged: m.flipped }
}

/** 목록 미리보기(140자)를 만들 본문 앞부분 — 인용 줄을 걷어 내고도 140자가 남을 만큼 */
const PREVIEW_SOURCE_CHARS = 4000

const HEAD = { id: true, folder: true, messageId: true, inReplyTo: true, references: true, subject: true, fromAddress: true, fromName: true, to: true, cc: true, date: true, seen: true } as const

/** 안 읽은 메일 — 받은함의 남이 보낸 것 가운데 웍스에서 읽지 않은 것 */
const isUnread = (m: { folder: string; seen: boolean; fromAddress: string }, me: string) => m.folder === "INBOX" && !m.seen && m.fromAddress.toLowerCase() !== me

async function threadIndex(userId: string) {
  // 계정과 메일 머리를 한 번에(DB 는 싱가포르, 함수는 서울 — 왕복 하나가 80ms 안팎이라 차례로 묻지 않는다)
  const [acc, rows] = await Promise.all([
    prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true } }),
    prisma.mailMessage.findMany({ where: { userId }, select: HEAD, orderBy: { date: "asc" } }),
  ])
  if (!acc?.secretEnc) return null
  return indexOf(acc.address, rows)
}

function indexOf(address: string, rows: Prisma.MailMessageGetPayload<{ select: typeof HEAD }>[]) {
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
  return { me: address, msgs: unique, map: buildThreads(unique, address) }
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
  /** 안 읽은 메일이 하나라도 있다 */
  unread: boolean
}

/** 스레드 목록 — 마지막 메일이 최근인 순 */
export async function listThreads(userId: string, q?: string): Promise<ThreadSummary[]> {
  const t0 = Date.now()
  // 머리 · 첨부 있는 메일 id 를 함께 묻는다(차례로 물으면 왕복마다 80ms)
  const [idx, attach] = await Promise.all([
    threadIndex(userId),
    prisma.mailMessage.findMany({ where: { userId, NOT: { attachments: { equals: [] } } }, select: { id: true } }),
  ])
  if (!idx) return []
  const me = idx.me.toLowerCase()
  const groups = new Map<string, typeof idx.msgs>()
  for (const m of idx.msgs) {
    const t = idx.map.get(m.id)!
    const g = groups.get(t)
    if (g) g.push(m)
    else groups.set(t, [m])
  }
  const lastIds = [...groups.values()].map((g) => g[g.length - 1].id)
  const t1 = Date.now()
  // 미리보기는 마지막 메일 본문 앞부분만 — 본문 전체(한 통 최대 200KB)를 받지 않는다
  const lasts = lastIds.length
    ? await prisma.$queryRaw<{ id: string; text: string }[]>`SELECT id, left(text, ${PREVIEW_SOURCE_CHARS}::int) AS text FROM "MailMessage" WHERE "userId" = ${userId} AND id = ANY(${lastIds}::text[])`
    : []
  const textOf = new Map(lasts.map((l) => [l.id, l.text]))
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
      unread: g.some((m) => isUnread(m, me)),
    }
    if (needle && ![s.subject, s.preview, ...s.people].some((x) => x.toLowerCase().includes(needle))) continue
    out.push(s)
  }
  console.info(`[mail:threads] db ${t1 - t0}ms + ${Date.now() - t1}ms · 메일 ${idx.msgs.length}통 · 스레드 ${groups.size}`)
  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt))
}

/** 이 시간보다 오래 가져오지 않았으면 nav 의 안 읽은 점을 보기 전에 짧게 가져온다 */
const NAV_SYNC_STALE_MS = 2 * 60_000
const NAV_SYNC_BUDGET_MS = 8_000

/**
 * nav 의 메일 안 읽은 점 — 남이 보낸 받은편지함 메일 가운데 웍스에서 읽지 않은 수(unread)와 가장 최근 날짜.
 * 점은 unread > 0 일 때(스레드 목록의 굵은 줄과 같은 기준, lib/chat-mail-side.ts).
 * 첫 가져오기가 끝난 계정만, 마지막 가져오기가 오래됐으면 짧게(8초) 더 가져온 뒤 본다
 */
export async function mailLatestInbox(userId: string): Promise<{ connected: boolean; latestAt: string | null; unread: number }> {
  const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { address: true, secretEnc: true, lastSyncAt: true } })
  if (!acc?.secretEnc) return { connected: false, latestAt: null, unread: 0 }
  if (acc.lastSyncAt && Date.now() - acc.lastSyncAt.getTime() > NAV_SYNC_STALE_MS) {
    await syncMail(userId, { budgetMs: NAV_SYNC_BUDGET_MS }).catch(() => {})
  }
  const others = { userId, folder: "INBOX", NOT: { fromAddress: { equals: acc.address, mode: "insensitive" as const } } }
  const [last, unread] = await Promise.all([
    prisma.mailMessage.findFirst({ where: others, orderBy: { date: "desc" }, select: { date: true } }),
    // 스레드 목록의 안 읽음과 같은 기준 — 받은함 · 남이 보낸 것 · 웍스에서 읽지 않은 것
    prisma.mailMessage.count({ where: { ...others, seen: false } }),
  ])
  return { connected: true, latestAt: last?.date.toISOString() ?? null, unread }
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
  /** 보여 줄 첨부 — 본문이 부른 이미지(cid) · 같은 파일의 사본은 뺐다 */
  attachments: StoredAttachment[]
  /** 받은함의 안 읽은 메일(열면 읽음으로 바뀐다) */
  unread: boolean
}

/** 한 스레드의 메일 — 시간순. 남의 스레드 id 를 주면 null */
export async function getThread(userId: string, threadId: string): Promise<{ subject: string; me: string; messages: ThreadMessage[] } | null> {
  const idx = await threadIndex(userId)
  if (!idx) return null
  const ids = idx.msgs.filter((m) => idx.map.get(m.id) === threadId).map((m) => m.id)
  if (!ids.length) return null
  let rows = await prisma.mailMessage.findMany({ where: { userId, id: { in: ids } }, orderBy: { date: "asc" } })
  if (rows.some((r) => needsReparse(r.attachments as unknown as StoredAttachment[]))) rows = await reparseOld(userId, rows)
  const me = idx.me.toLowerCase()
  return {
    subject: rows[0].subject || "(제목 없음)",
    me: idx.me,
    messages: rows.map((r) => {
      const t = splitQuotedText(r.text)
      const h = r.html ? splitQuotedHtml(r.html) : null
      const img = resolveInlineImages(
        h ? sanitizeMailHtml(h.body) : null,
        h?.quoted ? sanitizeMailHtml(h.quoted) : null,
        r.attachments as unknown as StoredAttachment[],
        (i) => apiUrl(`/api/mail/attachments/${r.id}/${i}?inline=1`),
      )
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
        html: dropDeadCid(img.html),
        htmlQuoted: dropDeadCid(img.htmlQuoted),
        attachments: img.attachments,
        unread: isUnread(r, me),
      }
    }),
  }
}

/** 한 번에 다시 읽는 예전 줄 수 — 스레드를 여는 데 오래 걸리지 않게. 나머지는 다음에 열 때 */
const REPARSE_MAX = 6

/**
 * 예전 형식으로 가져온 메일(첨부에 cid · sum 이 없고, 본문 이미지가 data: 로 들어가 큰 그림이면 HTML 이 잘린 것)을
 * 원문에서 다시 읽어 고친다. 받지 못하면 그대로 둔다(화면은 예전처럼 그린다)
 */
async function reparseOld<R extends { id: string; folder: string; uid: number; attachments: Prisma.JsonValue; html: string | null }>(userId: string, rows: R[]): Promise<R[]> {
  const creds = await credsOf(userId)
  if (!creds) return rows
  const t = await mailTransport()
  const old = rows.filter((r) => needsReparse(r.attachments as unknown as StoredAttachment[])).slice(0, REPARSE_MAX)
  const fixed = new Map<string, { html: string | null; attachments: Prisma.JsonValue }>()
  await Promise.all(
    old.map(async (r) => {
      try {
        const src = await within(t.source(creds, r.folder as Folder, r.uid), 15_000, "원문 다시 받기")
        if (!src) return
        const p = await parseMail(src)
        const data = { html: p.html ? sanitizeMailHtml(p.html).slice(0, 400_000) : null, attachments: attachmentMeta(p.attachments) as unknown as Prisma.InputJsonValue }
        await prisma.mailMessage.update({ where: { id: r.id }, data })
        fixed.set(r.id, data as { html: string | null; attachments: Prisma.JsonValue })
      } catch (e) {
        console.warn(`[mail:reparse] ${r.folder}/${r.uid} ${(e as Error).message}`)
      }
    }),
  )
  return rows.map((r) => (fixed.has(r.id) ? { ...r, ...fixed.get(r.id)! } : r))
}

export interface OutgoingFile {
  filename: string
  contentType: string
  content: Buffer
}

export type SendInput =
  /** messageId 를 주면 스레드의 그 메일에, 안 주면 마지막 메일에 회신 */
  | { kind: "reply"; threadId: string; messageId?: string; all: boolean; text: string; files: OutgoingFile[]; to?: Addr[]; cc?: Addr[]; bcc?: Addr[]; subject?: string; quoted?: boolean }
  /** 스레드의 한 통(안 주면 마지막)을 원문 · 첨부째 전달 — 새 줄기로 나간다 */
  | { kind: "forward"; threadId: string; messageId?: string; to: Addr[]; cc: Addr[]; text: string; files: OutgoingFile[]; bcc?: Addr[]; subject?: string; quoted?: boolean }
  | { kind: "new"; to: Addr[]; cc: Addr[]; subject: string; text: string; files: OutgoingFile[]; bcc?: Addr[] }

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
    const parts = outgoingParts(src, creds.address, input.kind === "reply" ? { ...input, kind: "reply" } : { ...input, kind: "forward" })
    ;({ to, cc, subject, text, headers } = parts)
    if (input.kind === "forward") {
      // 원 메일의 첨부도 함께 — 원문을 IMAP 에서 받아 꺼낸다
      let raw: Buffer | null
      try {
        raw = await within((await mailTransport()).source(creds, row.folder as Folder, row.uid), 20_000, "원 메일 받기")
      } catch {
        return { ok: false, error: "원 메일의 첨부를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요" }
      }
      // 같은 내용의 사본은 한 번만(전달 메일은 원 메일 이미지를 한 벌 더 붙여 오기도 한다)
      const sums = new Set<string>()
      const orig = raw
        ? (await parseMail(raw)).attachments
            .filter((a) => !a.checksum || (!sums.has(a.checksum) && !!sums.add(a.checksum)))
            .map((a, i) => ({ filename: a.filename ?? `첨부 ${i + 1}`, contentType: a.contentType, content: a.content }))
        : []
      files = [...orig, ...input.files]
      if (files.reduce((n, f) => n + f.content.length, 0) > ATTACH_LIMIT) return { ok: false, error: "첨부는 합계 25MB 까지입니다" }
    }
  } else {
    to = input.to
    cc = input.cc
    subject = input.subject
    text = input.text
  }
  if (!to.length) return { ok: false, error: "받는 사람이 없습니다" }
  const bcc = input.bcc ?? []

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
    // 숨은참조는 여기 넣지 않는다 — streamTransport 는 Bcc 머리를 지우지 않아 받는 사람 모두에게 보였다(lib/mail/compose.test.ts).
    // 봉투(envelopeRecipients)에만 든다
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
    await within(t.send(creds, raw, { from: creds.address, to: envelopeRecipients(to, cc, bcc) }), SMTP_LIMIT_MS, "발송")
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

/**
 * 한 메일의 첨부 전부 — 원문을 받아 꺼낸 것을 잠깐 들고 있는다. 썸네일 격자는 같은 메일의 그림을 한꺼번에 부르므로
 * 같은 원문을 여러 번 받지 않게 받는 중인 것도 같이 기다린다
 */
const ATTACH_CACHE_MS = 2 * 60_000
const ATTACH_CACHE_MAX = 6
const attachCache = new Map<string, { at: number; files: Promise<OutgoingFile[] | null> }>()

async function attachmentsOf(userId: string, messageId: string): Promise<OutgoingFile[] | null> {
  const key = `${userId}:${messageId}`
  const hit = attachCache.get(key)
  if (hit && Date.now() - hit.at < ATTACH_CACHE_MS) return hit.files
  const files = (async () => {
    const row = await prisma.mailMessage.findFirst({ where: { id: messageId, userId }, select: { folder: true, uid: true } })
    if (!row) return null
    const creds = await credsOf(userId)
    if (!creds) return null
    const src = await (await mailTransport()).source(creds, row.folder as Folder, row.uid)
    if (!src) return null
    return (await parseMail(src)).attachments.map((a, i) => ({ filename: a.filename ?? `첨부 ${i + 1}`, contentType: a.contentType, content: a.content }))
  })()
  attachCache.set(key, { at: Date.now(), files })
  files.then((f) => f ?? attachCache.delete(key), () => attachCache.delete(key))
  while (attachCache.size > ATTACH_CACHE_MAX) attachCache.delete(attachCache.keys().next().value!)
  return files
}

/** 첨부 하나 — 열 때 IMAP 에서 원문을 받아 그 첨부만 꺼낸다 */
export async function getAttachment(userId: string, messageId: string, index: number): Promise<OutgoingFile | null> {
  return (await attachmentsOf(userId, messageId))?.[index] ?? null
}
