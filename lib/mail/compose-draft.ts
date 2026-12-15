// 메일 작성 패널의 초안 — 새 메일 · 답장 · 전체답장 · 전달이 같은 꼴을 쓴다. 순수 함수. 시험: lib/mail/compose-draft.test.ts
//
// 회신 · 전달은 받는 사람 · 제목 · 인용을 화면이 채워 연다. 보낼 때는 인용을 본문 뒤에 붙여 quoted=1 로 보낸다 —
// 서버(lib/mail/compose.ts outgoingParts)는 그때 인용을 다시 붙이지 않는다.
import { forwardSubject, quotedOriginal, replyRecipients, replySubject, type Addr } from "./compose"

export type DraftKind = "new" | "reply" | "all" | "forward"

/** 이미 올린 첨부 — 새로고침 뒤 되살리거나 다른 화면(옴니스 메일 초안 카드)에서 넘겨받는다 */
export interface DraftFile {
  fileId: string
  name: string
  size: number
}

export interface ComposeDraft {
  kind: DraftKind
  threadId?: string
  messageId?: string
  to: string
  cc: string
  bcc: string
  subject: string
  text: string
  /** 회신 · 전달의 인용 — 본문 아래 접혀 있다가 보낼 때 붙는다. 지우면 빈 문자열 */
  quote: string
  files: DraftFile[]
  /** 전달할 때 원 메일 첨부 수(서버가 붙인다) */
  forwardFiles?: number
  /** 인용을 서버가 붙인다 — 원 메일을 화면이 갖고 있지 않은 회신(옴니스 메일 초안 카드의 「고쳐 쓰기」) */
  serverQuote?: boolean
  /** 웍스 임시보관함의 UID — 거기서 다시 연 초안. 다시 저장하면 이 통을 바꾸고, 보내면 지운다 */
  draftUid?: number
}

/** 회신 · 전달할 원 메일 — 스레드 화면의 ThreadMessage 에서 쓰는 칸만 */
export interface SourceMessage {
  id: string
  fromName: string | null
  fromAddress: string
  to: Addr[]
  cc: Addr[]
  date: string
  subject: string
  body: string
  quoted: string
  attachments: unknown[]
}

/** 「이름 <주소>」 — 이름에 쉼표 · 꺾쇠가 있으면 따옴표로 싼다. 서버 addrs() 가 그대로 읽는 꼴 */
export function formatAddr(a: { name?: string | null; address: string }): string {
  const name = a.name?.trim()
  if (!name || name.toLowerCase() === a.address.toLowerCase()) return a.address
  return /[,;<>"]/.test(name) ? `"${name.replace(/"/g, "")}" <${a.address}>` : `${name} <${a.address}>`
}

/** 받는 사람 칸 → 주소 목록(주소 꼴인 것만). 「이름 <주소>」 · 「"이름" <주소>」 · 「주소」 */
export function parseAddrList(field: string): { name: string | null; address: string }[] {
  return field
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((part) => {
      const m = /^(.*)<([^>]+)>$/.exec(part)
      const address = (m ? m[2] : part).trim()
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) return []
      return [{ name: m ? m[1].trim().replace(/^"|"$/g, "") || null : null, address }]
    })
}

export const formatAddrs = (list: { name?: string | null; address: string }[]) => list.map(formatAddr).join(", ")

/** 받는 사람 칸 뒤에 한 사람을 붙인다 — 이미 있으면 그대로 */
export function appendAddr(field: string, a: { name?: string | null; address: string }): string {
  const parts = field.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean)
  const key = a.address.toLowerCase()
  if (parts.some((p) => (/<([^>]+)>/.exec(p)?.[1] ?? p).trim().toLowerCase() === key)) return field
  return [...parts, formatAddr(a)].join(", ") + ", "
}

export function emptyDraft(init: Partial<ComposeDraft> = {}): ComposeDraft {
  return { kind: "new", to: "", cc: "", bcc: "", subject: "", text: "", quote: "", files: [], ...init }
}

/** 답장 · 전체답장 · 전달 초안 — 원 메일에서 받는 사람 · 제목 · 인용을 채운다 */
export function draftFrom(kind: Exclude<DraftKind, "new">, threadId: string, m: SourceMessage, me: string): ComposeDraft {
  const src = {
    messageId: null,
    references: [],
    subject: m.subject,
    fromAddress: m.fromAddress,
    fromName: m.fromName,
    to: m.to,
    cc: m.cc,
    date: new Date(m.date),
    text: [m.body, m.quoted].filter((s) => s.trim()).join("\n\n"),
  }
  const quote = quotedOriginal(src)
  if (kind === "forward")
    return emptyDraft({ kind, threadId, messageId: m.id, subject: forwardSubject(m.subject), quote, forwardFiles: m.attachments.length })
  const r = replyRecipients(src, me, kind === "all")
  return emptyDraft({ kind, threadId, messageId: m.id, to: formatAddrs(r.to), cc: formatAddrs(r.cc), subject: replySubject(m.subject), quote })
}

/** 쓴 것이 있는가 — 닫을 때 버릴지 물을지 정한다. 회신이 미리 채운 받는 사람 · 제목 · 인용은 쓴 것으로 치지 않는다 */
export function hasContent(d: ComposeDraft, base?: ComposeDraft | null): boolean {
  if (d.text.trim() || d.files.length || d.bcc.trim()) return true
  const b = base ?? emptyDraft({ kind: d.kind })
  return d.to.trim() !== b.to.trim() || d.cc.trim() !== b.cc.trim() || d.subject.trim() !== b.subject.trim()
}

/** 보낼 FormData 의 칸들 — 인용은 본문 뒤에 붙이고 quoted=1 */
export function sendFields(d: ComposeDraft, fileIds: string[]): [string, string][] {
  const out: [string, string][] = []
  const kind = d.kind === "new" ? "new" : d.kind === "forward" ? "forward" : "reply"
  out.push(["kind", kind])
  if (kind !== "new") {
    out.push(["threadId", d.threadId ?? ""], ["messageId", d.messageId ?? ""], ["all", d.kind === "all" ? "1" : "0"])
    if (!d.serverQuote) out.push(["quoted", "1"])
  }
  out.push(["to", d.to], ["cc", d.cc], ["bcc", d.bcc], ["subject", d.subject])
  out.push(["text", d.quote.trim() ? `${d.text.trimEnd()}\n\n${d.quote}` : d.text])
  for (const id of fileIds) out.push(["fileIds", id])
  if (d.draftUid) out.push(["draftUid", String(d.draftUid)])
  return out
}

/** 보내기를 누를 수 있는가 — 받는 사람이 있어야 한다. 새 메일은 제목도 */
export function canSend(d: ComposeDraft): boolean {
  if (!d.to.replace(/[,;\s]/g, "")) return false
  if (d.kind === "new" && !d.subject.trim()) return false
  if (d.kind !== "new" && d.kind !== "forward" && !d.text.trim()) return false
  return true
}

/** 새로고침 대비 저장본 — 모양이 어긋나면 버린다 */
export function parseSavedDraft(raw: string | null): { draft: ComposeDraft; open: boolean } | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { draft?: Partial<ComposeDraft>; open?: boolean }
    const d = v.draft
    if (!d || typeof d !== "object" || !["new", "reply", "all", "forward"].includes(String(d.kind))) return null
    const str = (x: unknown) => (typeof x === "string" ? x : "")
    const files = Array.isArray(d.files)
      ? d.files.filter((f): f is DraftFile => !!f && typeof f.fileId === "string" && typeof f.name === "string" && typeof f.size === "number")
      : []
    return {
      open: v.open !== false,
      draft: {
        kind: d.kind as DraftKind,
        threadId: d.threadId ? str(d.threadId) : undefined,
        messageId: d.messageId ? str(d.messageId) : undefined,
        to: str(d.to),
        cc: str(d.cc),
        bcc: str(d.bcc),
        subject: str(d.subject),
        text: str(d.text),
        quote: str(d.quote),
        files,
        forwardFiles: typeof d.forwardFiles === "number" ? d.forwardFiles : undefined,
        ...(d.serverQuote ? { serverQuote: true } : {}),
        ...(typeof d.draftUid === "number" ? { draftUid: d.draftUid } : {}),
      },
    }
  } catch {
    return null
  }
}

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
export const isEmail = (s: string) => EMAIL_RE.test(s.trim())

/** 칩 하나의 꼴 — 「이름 <주소>」 · 「주소」 · 그 밖(주소가 아님) */
export function chipOf(token: string): { name: string | null; address: string; valid: boolean } {
  const m = /^(.*)<([^>]+)>$/.exec(token.trim())
  const address = (m ? m[2] : token).trim()
  return { name: m ? m[1].trim().replace(/^"|"$/g, "") || null : null, address, valid: isEmail(address) }
}

/**
 * 받는 사람 칸 → 확정된 칩 · 치는 중인 글자. 칸 문자열은 「칩, 칩, 치는 중」 — 구분자(쉼표 · 세미콜론 · 줄바꿈)로 끝나면 치는 중은 없다.
 * 초안은 이 문자열 하나를 그대로 들고 보낸다(치는 중인 것도 보낼 때는 받는 사람이다)
 */
export function splitField(field: string): { chips: string[]; typing: string } {
  const parts = field.split(/[,;\n]/)
  const typing = parts.pop() ?? ""
  return { chips: parts.map((s) => s.trim()).filter(Boolean), typing: typing.replace(/^\s+/, "") }
}

const joinChips = (chips: string[], typing = "") => (chips.length ? chips.join(", ") + ", " : "") + typing

/** 치는 중인 글자를 칩으로 */
export function commitTyping(field: string): string {
  const { chips, typing } = splitField(field)
  return joinChips(typing.trim() ? [...chips, typing.trim()] : chips)
}

/** 칩 하나를 뺀다(치는 중인 글자는 그대로) */
export function removeChip(field: string, index: number): string {
  const { chips, typing } = splitField(field)
  return joinChips(chips.filter((_, i) => i !== index), typing)
}

/** 치는 중인 글자를 이 사람으로 바꿔 칩으로 — 추천을 눌렀을 때 */
export function pickInto(field: string, a: { name?: string | null; address: string }): string {
  const { chips } = splitField(field)
  const key = a.address.toLowerCase()
  if (chips.some((c) => chipOf(c).address.toLowerCase() === key)) return joinChips(chips)
  return joinChips([...chips, formatAddr(a)])
}

/** 붙여넣은 글 → 칩들. 쉼표 · 세미콜론 · 줄바꿈으로 나누고, 꺾쇠 없이 공백으로 이어진 주소들도 나눈다 */
export function pastedTokens(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((part) => (!part.includes("<") && part.split(/\s+/).every(isEmail) ? part.split(/\s+/) : [part]))
}

/** 칩을 더한다 — 붙여넣기 */
export function addTokens(field: string, tokens: string[]): string {
  const { chips } = splitField(field)
  return joinChips([...chips, ...tokens])
}

/** 접힌 받는 사람 한 줄 — 「노혜린 외 3명」. 받는 사람 · 참조 · 숨은참조를 모두 센다 */
export function recipientSummary(d: Pick<ComposeDraft, "to" | "cc" | "bcc">): string {
  const all = [d.to, d.cc, d.bcc].flatMap((f) => {
    const { chips, typing } = splitField(f)
    return typing.trim() ? [...chips, typing.trim()] : chips
  })
  if (!all.length) return ""
  const first = chipOf(all[0])
  const name = first.name || first.address
  return all.length === 1 ? name : `${name} 외 ${all.length - 1}명`
}
