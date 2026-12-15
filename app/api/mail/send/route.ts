import { after, NextRequest, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { ATTACH_LIMIT, sendMail, type OutgoingFile } from "@/lib/mail/service"
import { MAIL_ATTACH_LIMIT_ERROR, parseFileIds } from "@/lib/mail/attach"
import { loadMailFiles } from "@/lib/mail/attach-server"
import { deleteDraft } from "@/lib/mail/imap-draft-server"
import type { Addr } from "@/lib/mail/compose"

export const runtime = "nodejs"
export const maxDuration = 60

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
/** 「이름 <a@b.c>, d@e.f」 → 주소 목록. 하나라도 틀리면 null */
function addrs(raw: string): Addr[] | null {
  const out: Addr[] = []
  for (const part of raw.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(.*)<([^>]+)>$/.exec(part)
    const address = (m ? m[2] : part).trim()
    if (!EMAIL.test(address)) return null
    out.push({ name: m ? m[1].trim().replace(/^"|"$/g, "") || null : null, address })
  }
  return out
}

/** 보내기 — 사용자가 보내기를 누른 요청만 온다. multipart(첨부 포함) */
export async function POST(req: NextRequest) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const form = await req.formData().catch(() => null)
  if (!form) return apiError(400, "잘못된 요청입니다")
  const text = String(form.get("text") ?? "")
  // 첨부는 화면이 먼저 올린 파일의 id(fileIds) — 운영 Vercel 은 요청 본문 4.5MB 를 넘으면 막는다(lib/mail/attach.ts).
  // 「files」(본문에 실린 파일)는 배포 전에 열어 둔 화면이 보내는 것 — 작은 첨부만 닿는다
  const ids = parseFileIds(form.getAll("fileIds"))
  if (!ids) return apiError(400, "잘못된 요청입니다")
  const loaded = await loadMailFiles(me.id, ids)
  if (!loaded.ok) return apiError(loaded.status, loaded.error)
  const files: OutgoingFile[] = [...loaded.files]
  let total = files.reduce((n, f) => n + f.content.length, 0)
  for (const f of form.getAll("files")) {
    if (!(f instanceof File)) continue
    total += f.size
    if (total > ATTACH_LIMIT) return apiError(400, MAIL_ATTACH_LIMIT_ERROR)
    files.push({ filename: f.name, contentType: f.type || "application/octet-stream", content: Buffer.from(await f.arrayBuffer()) })
  }
  // 보낸편지함 사본 · 다시 가져오기는 응답 뒤에 — 화면은 SMTP 가 받자마자 「보냈습니다」
  const defer = (fn: () => Promise<void>) => after(fn)
  const kind = form.get("kind")
  // 화면이 만든 보내기 번호 — 다시 시도해도 한 번만 나간다
  const sendId = /^[A-Za-z0-9-]{8,64}$/.test(String(form.get("sendId") ?? "")) ? String(form.get("sendId")) : undefined
  // 숨은참조 — 모든 종류. 작성 패널(components/mail/compose-panel.tsx)이 보낸다
  const bcc = addrs(String(form.get("bcc") ?? ""))
  if (!bcc) return apiError(400, "숨은참조 주소를 확인해 주세요")
  // 화면이 인용을 본문에 넣어 보냈다 — 서버가 다시 붙이지 않는다
  const quoted = form.get("quoted") === "1"
  const subjectEdit = form.has("subject") ? String(form.get("subject") ?? "").trim() || undefined : undefined
  let r
  if (kind === "reply") {
    if (!text.trim()) return apiError(400, "내용을 써 주세요")
    // 받는 사람을 고쳐 보냈으면 그대로, 안 보냈으면 원 메일에서 만든다
    let edits: { to?: typeof bcc; cc?: typeof bcc } = {}
    if (form.has("to")) {
      const to = addrs(String(form.get("to") ?? ""))
      const cc = addrs(String(form.get("cc") ?? ""))
      if (!to || !to.length) return apiError(400, "받는 사람 주소를 확인해 주세요")
      if (!cc) return apiError(400, "참조 주소를 확인해 주세요")
      edits = { to, cc }
    }
    r = await sendMail(me.id, me.name, { kind: "reply", threadId: String(form.get("threadId") ?? ""), messageId: String(form.get("messageId") ?? "") || undefined, all: form.get("all") === "1", text, files, ...edits, bcc, subject: subjectEdit, quoted }, sendId, defer)
  } else if (kind === "forward") {
    const to = addrs(String(form.get("to") ?? ""))
    const cc = addrs(String(form.get("cc") ?? ""))
    if (!to || !to.length) return apiError(400, "받는 사람 주소를 확인해 주세요")
    if (!cc) return apiError(400, "참조 주소를 확인해 주세요")
    r = await sendMail(me.id, me.name, { kind: "forward", threadId: String(form.get("threadId") ?? ""), messageId: String(form.get("messageId") ?? "") || undefined, to, cc, bcc, text, files, subject: subjectEdit, quoted }, sendId, defer)
  } else {
    const to = addrs(String(form.get("to") ?? ""))
    const cc = addrs(String(form.get("cc") ?? ""))
    if (!to || !to.length) return apiError(400, "받는 사람 주소를 확인해 주세요")
    if (!cc) return apiError(400, "참조 주소를 확인해 주세요")
    const subject = String(form.get("subject") ?? "").trim()
    if (!subject) return apiError(400, "제목을 써 주세요")
    r = await sendMail(me.id, me.name, { kind: "new", to, cc, bcc, subject, text, files }, sendId, defer)
  }
  if (!r.ok) return apiError(400, r.error)
  // 임시보관에서 다시 연 메일 — 보냈으니 임시보관함에서 지운다(응답 뒤에)
  const draftUid = Number(form.get("draftUid"))
  if (Number.isInteger(draftUid) && draftUid > 0) defer(async () => void (await deleteDraft(me.id, draftUid)))
  return NextResponse.json(r)
}
