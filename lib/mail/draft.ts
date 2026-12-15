// 옴니스 AI · MCP 의 메일 초안 — 서버 전용. 초안을 만들고 확인만 한다. 보내기는 사람이 초안 카드의 「보내기」 를 눌렀을 때
// app/api/agent/mail-draft/[stepId]/route.ts 가 sendMail 을 부른다(AI 가 혼자 보내는 길은 없다 — 2026-12-15 정우창).
import { prisma } from "@/lib/db"
import { MAIL_ATTACH_LIMIT, MAIL_ATTACH_LIMIT_ERROR, MAIL_ATTACH_MAX_FILES } from "./attach"
import { replyRecipients, replySubject, type Addr } from "./compose"
import { getThread } from "./service"

export interface MailDraft {
  kind: "reply" | "new"
  /** 답장 — 스레드 · 답할 메일 · 전체 답장 */
  threadId?: string
  messageId?: string
  all?: boolean
  /** 카드에 보이는 받는 사람 · 참조 · 제목(답장은 보낼 때 서버가 같은 규칙으로 다시 정한다) */
  to: Addr[]
  cc: Addr[]
  subject: string
  text: string
  files: { id: string; name: string; size: number }[]
}

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** 「이름 <a@b.c>」 · 「a@b.c」 목록 → 주소. 하나라도 틀리면 그 값을 돌려준다 */
export function parseAddrs(raw: unknown): { ok: true; addrs: Addr[] } | { ok: false; bad: string } {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,;\n]/) : []
  const out: Addr[] = []
  for (const part of list.map((s) => String(s).trim()).filter(Boolean)) {
    const m = /^(.*)<([^>]+)>$/.exec(part)
    const address = (m ? m[2] : part).trim()
    if (!EMAIL.test(address)) return { ok: false, bad: part }
    out.push({ name: m ? m[1].trim().replace(/^"|"$/g, "") || null : null, address })
  }
  return { ok: true, addrs: out }
}

type FileRow = { id: string; name: string; path: string; size: number; mimeType: string; privateToUserId: string | null; messageId: string | null; taskId: string | null }

/**
 * 초안에 붙일 수 있는 파일 — 내가 메일 탭에서 올린 파일(나만 보는 · 어디에도 안 붙은 것) 또는
 * 내 옴니스 대화(나 혼자 있는 옴니스 방)의 글에 붙은 파일(옴니스가 만든 파일 · 내가 올린 파일)
 */
export async function draftFiles(userId: string, ids: string[]): Promise<{ ok: true; rows: FileRow[] } | { ok: false; error: string }> {
  const uniq = [...new Set(ids.map((s) => s.trim()).filter(Boolean))]
  if (!uniq.length) return { ok: true, rows: [] }
  if (uniq.length > MAIL_ATTACH_MAX_FILES) return { ok: false, error: `첨부는 ${MAIL_ATTACH_MAX_FILES}개까지입니다` }
  const rows = await prisma.file.findMany({
    where: { id: { in: uniq } },
    select: {
      id: true, name: true, path: true, size: true, mimeType: true, privateToUserId: true, messageId: true, taskId: true,
      message: { select: { deletedAt: true, room: { select: { kind: true, createdById: true, _count: { select: { members: true } } } } } },
    },
  })
  const out: FileRow[] = []
  let total = 0
  for (const id of uniq) {
    const r = rows.find((x) => x.id === id)
    const own = !!r && r.privateToUserId === userId && !r.messageId && !r.taskId
    const room = r?.message?.room
    const inMyOmnis = !!r && !r.taskId && !!r.message && !r.message.deletedAt && room?.kind === "OMNIS_DM" && room.createdById === userId && room._count.members === 1
    if (!r || !(own || inMyOmnis)) return { ok: false, error: `첨부할 수 없는 파일입니다: ${id}` }
    total += r.size
    if (total > MAIL_ATTACH_LIMIT) return { ok: false, error: MAIL_ATTACH_LIMIT_ERROR }
    const { message: _m, ...row } = r
    void _m
    out.push(row)
  }
  return { ok: true, rows: out }
}

/** 도구 입력 → 초안. 답장이면 스레드를 열어 받는 사람 · 제목을 보낼 때와 같은 규칙으로 채운다 */
export async function buildMailDraft(userId: string, myAddress: string, args: Record<string, unknown>): Promise<{ ok: true; draft: MailDraft } | { ok: false; error: string }> {
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "")
  const kind = s(args.kind)
  const text = typeof args.body === "string" ? args.body.trim() : ""
  if (!text) return { ok: false, error: "본문(body)을 주세요." }
  const files = await draftFiles(userId, Array.isArray(args.attachments) ? args.attachments.map(String) : [])
  if (!files.ok) return files
  const fileList = files.rows.map((f) => ({ id: f.id, name: f.name, size: f.size }))
  if (kind === "reply") {
    const threadId = s(args.thread_id)
    if (!threadId) return { ok: false, error: "답장할 thread_id 를 주세요(search_mail 의 thread 값)." }
    const thread = await getThread(userId, threadId)
    if (!thread) return { ok: false, error: "그 메일 대화를 찾지 못했습니다." }
    const messageId = s(args.message_id) || thread.messages[thread.messages.length - 1].id
    if (!thread.messages.some((m) => m.id === messageId)) return { ok: false, error: "그 대화에 없는 메일입니다." }
    const row = await prisma.mailMessage.findFirst({ where: { id: messageId, userId } })
    if (!row) return { ok: false, error: "그 메일을 찾지 못했습니다." }
    const all = args.all === true
    const { to, cc } = replyRecipients({ ...row, to: row.to as unknown as Addr[], cc: row.cc as unknown as Addr[] }, myAddress, all)
    return { ok: true, draft: { kind: "reply", threadId, messageId, all, to, cc, subject: replySubject(row.subject), text, files: fileList } }
  }
  if (kind === "new") {
    const to = parseAddrs(args.to)
    if (!to.ok) return { ok: false, error: `받는 사람 주소를 확인해 주세요: ${to.bad}` }
    if (!to.addrs.length) return { ok: false, error: "받는 사람(to)을 주세요." }
    const cc = parseAddrs(args.cc)
    if (!cc.ok) return { ok: false, error: `참조 주소를 확인해 주세요: ${cc.bad}` }
    const subject = s(args.subject)
    if (!subject) return { ok: false, error: "제목(subject)을 주세요." }
    return { ok: true, draft: { kind: "new", to: to.addrs, cc: cc.addrs, subject, text, files: fileList } }
  }
  return { ok: false, error: "kind 는 reply 또는 new 입니다." }
}

const addrText = (list: Addr[]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ") || "없음"

/** 초안 → 도구 결과 글(MCP · 앱 AI 공용). 보내지 않았다는 것을 맨 앞에 */
export function draftText(d: MailDraft): string {
  return [
    "메일 초안 — 아직 보내지 않았습니다.",
    `받는 사람: ${addrText(d.to)}`,
    `참조: ${addrText(d.cc)}`,
    `제목: ${d.subject}`,
    `첨부: ${d.files.length ? d.files.map((f) => f.name).join(", ") : "없음"}`,
    "",
    d.text,
  ].join("\n")
}
