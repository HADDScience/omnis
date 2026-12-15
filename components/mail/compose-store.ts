"use client"

// 메일 작성 패널의 상태 — 화면 어디서든 openMailCompose 로 연다(메일 탭 · 스레드 · 옴니스 메일 초안 카드의 「고쳐 쓰기」).
// 패널(compose-host.tsx)은 앱 셸에 하나만 있고 탭을 옮겨도 남는다. 초안은 사람별로 localStorage 에 둬 새로고침 뒤 되살린다.
import { useSyncExternalStore } from "react"
import { toast } from "sonner"
import { commitTyping, emptyDraft, formatAddrs, hasContent, parseSavedDraft, type ComposeDraft } from "@/lib/mail/compose-draft"
import type { Addr } from "@/lib/mail/compose"

export type ComposeView = "open" | "min" | "max"

export interface ComposeState {
  draft: ComposeDraft | null
  /** 연 때의 초안 — 회신이 미리 채운 칸은 「쓴 것」 으로 치지 않으려고 */
  base: ComposeDraft | null
  view: ComposeView
  /** 쓰던 초안이 있는데 새로 열라고 했을 때 — 바꿀지 묻는 동안 여기 둔다 */
  pending: ComposeDraft | null
  /** 임시 저장하고 닫았다 — 메일 목록 위 한 줄에서 다시 연다 */
  saved: ComposeDraft | null
  /** 연 횟수 — 패널이 처음 칸에 초점을 줄 때 쓴다 */
  seq: number
}

let state: ComposeState = { draft: null, base: null, view: "open", pending: null, saved: null, seq: 0 }
const listeners = new Set<() => void>()
let storageKey: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | undefined

function emit(next: Partial<ComposeState>) {
  state = { ...state, ...next }
  listeners.forEach((l) => l())
  scheduleSave()
}

function scheduleSave() {
  if (!storageKey) return
  clearTimeout(saveTimer)
  const key = storageKey
  saveTimer = setTimeout(() => {
    try {
      const d = state.draft ?? state.saved
      if (!d || !hasContent(d, state.draft ? state.base : null)) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify({ draft: d, open: !!state.draft, base: state.base }))
    } catch {}
  }, 300)
}

/** 앱 셸이 사람이 정해지면 부른다 — 그 사람의 저장본을 되살린다 */
export function bindComposeUser(userId: string | null) {
  const key = userId ? `omnis:mail-draft:${userId}` : null
  if (key === storageKey) return
  storageKey = key
  state = { draft: null, base: null, view: "open", pending: null, saved: null, seq: state.seq }
  if (key) {
    let raw: string | null = null
    try {
      raw = localStorage.getItem(key)
    } catch {}
    const saved = parseSavedDraft(raw)
    let base: ComposeDraft | null = null
    try {
      base = raw ? (parseSavedDraft(JSON.stringify({ draft: (JSON.parse(raw) as { base?: unknown }).base }))?.draft ?? null) : null
    } catch {}
    if (saved) state = saved.open ? { ...state, draft: saved.draft, base, seq: state.seq + 1 } : { ...state, saved: saved.draft }
  }
  listeners.forEach((l) => l())
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function useComposeState(): ComposeState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

export function getComposeState(): ComposeState {
  return state
}

/** 초안을 연다 — 쓰던 것이 있으면 바꿀지 먼저 묻는다(pending) */
export function openDraft(input: ComposeDraft) {
  // 미리 채운 받는 사람 · 참조 · 숨은참조는 칩으로 — 치는 칸에 남기지 않는다
  const draft = { ...input, to: commitTyping(input.to), cc: commitTyping(input.cc), bcc: commitTyping(input.bcc) }
  const cur = state.draft
  if (cur && hasContent(cur, state.base)) {
    emit({ pending: draft, view: state.view === "min" ? "open" : state.view })
    return
  }
  emit({ draft, base: draft, pending: null, saved: null, view: state.view === "max" ? "max" : "open", seq: state.seq + 1 })
}

export function resolvePending(replace: boolean) {
  const p = state.pending
  if (!p) return
  // 쓰던 것은 임시보관함에 저장해 둔다
  if (replace) {
    const cur = state.draft
    const changed = !!cur && hasContent(cur, state.base)
    emit({ draft: p, base: p, pending: null, seq: state.seq + 1 })
    if (cur && changed) void saveToDrafts(cur)
  } else emit({ pending: null })
}

export function updateDraft(patch: Partial<ComposeDraft>) {
  if (!state.draft) return
  emit({ draft: { ...state.draft, ...patch } })
}

export function setComposeView(view: ComposeView) {
  emit({ view })
}

/** 임시보관함이 바뀌었다 — 메일 목록이 다시 읽는다 */
export const MAIL_DRAFTS_EVENT = "omnis:mail-drafts"
const draftsChanged = () => window.dispatchEvent(new CustomEvent(MAIL_DRAFTS_EVENT))
/** 보냈거나 지운 임시보관 uid — 서버가 늦게 지워도 목록에 다시 뜨지 않게 거른다(IMAP uid 는 다시 쓰지 않는다) */
export const goneDrafts = new Set<number>()

/** 웍스 임시보관함에 저장한다. 닿지 못하면 이 기기에 남겨(saved) 메일 목록 위에서 다시 연다 */
export async function saveToDrafts(d: ComposeDraft): Promise<boolean> {
  try {
    const body = JSON.stringify({ draft: d, replaceUid: d.draftUid })
    const r = await fetch("/api/mail/drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < 60_000 })
    if (!r.ok) throw new Error(String(r.status))
    draftsChanged()
    return true
  } catch {
    emit({ saved: d })
    return false
  }
}

/**
 * 닫는다 — save 면 쓴 것이 있을 때만 임시보관함에 저장한다(바꾼 것이 없으면 그대로 둔다). 아니면 버린다.
 * 버릴 때 임시보관에서 다시 연 초안이면 그 통도 지운다(실행취소 가능)
 */
export function closeCompose(save: boolean) {
  const d = state.draft
  const changed = !!d && hasContent(d, state.base)
  emit({ draft: null, base: null, pending: null, view: "open" })
  if (!d) return
  if (save && changed) void saveToDrafts(d)
  else if (!save && d.draftUid) void deleteDraftWithUndo(d.draftUid)
  else if (!save && changed) {
    // 저장한 적 없는 것을 버렸다 — 실행취소가 그대로 다시 연다
    const base = state.base
    toast("임시보관 메시지를 삭제했습니다", {
      id: "mail-draft-discarded",
      action: { label: "실행취소", onClick: () => emit({ draft: d, base, pending: null, view: "open", seq: state.seq + 1 }) },
    })
  }
}

/** 임시보관함의 한 통을 연다 */
export async function openSavedDraft(uid: number): Promise<boolean> {
  const r = await fetch(`/api/mail/drafts/${uid}`, { cache: "no-store" }).catch(() => null)
  const j = r?.ok ? ((await r.json().catch(() => null)) as { draft?: unknown } | null) : null
  const parsed = j ? parseSavedDraft(JSON.stringify({ draft: j.draft })) : null
  if (!parsed) return false
  openDraft({ ...parsed.draft, draftUid: uid })
  return true
}

/** 지운다 — 곧바로 지우고, 토스트의 「실행취소」 가 지운 것을 다시 저장한다 */
export async function deleteDraftWithUndo(uid: number, onGone?: () => void): Promise<boolean> {
  const r = await fetch(`/api/mail/drafts/${uid}`, { method: "DELETE" }).catch(() => null)
  if (!r?.ok) {
    toast.error("임시보관 메시지를 지우지 못했습니다")
    draftsChanged()
    return false
  }
  goneDrafts.add(uid)
  onGone?.()
  draftsChanged()
  const j = (await r.json().catch(() => null)) as { draft?: unknown } | null
  const gone = j?.draft ? parseSavedDraft(JSON.stringify({ draft: j.draft }))?.draft : null
  toast("임시보관 메시지를 삭제했습니다", {
    id: `mail-draft-deleted-${uid}`,
    ...(gone ? { action: { label: "실행취소", onClick: () => void saveToDrafts({ ...gone, draftUid: undefined }) } } : {}),
  })
  return true
}

/** 임시 저장한 것을 다시 연다 */
export function reopenSaved() {
  const s = state.saved
  if (!s) return
  if (state.draft && hasContent(state.draft, state.base)) {
    emit({ pending: s, saved: null })
    return
  }
  emit({ draft: s, base: emptyDraft({ kind: s.kind }), saved: null, view: "open", seq: state.seq + 1 })
}

/** 보낸 뒤 — 초안을 지우고 메일 화면이 목록 · 스레드를 다시 읽게 알린다 */
export const MAIL_SENT_EVENT = "omnis:mail-sent"
export function finishSent(threadId: string | null) {
  const fromDrafts = state.draft?.draftUid
  emit({ draft: null, base: null, pending: null, view: "open" })
  window.dispatchEvent(new CustomEvent(MAIL_SENT_EVENT, { detail: { threadId } }))
  // 임시보관에서 연 것 — 서버가 보낸 뒤 지운다. 목록에서는 곧바로 빼고, 조금 뒤 다시 읽는다
  if (fromDrafts) {
    goneDrafts.add(fromDrafts)
    draftsChanged()
    setTimeout(draftsChanged, 1500)
  }
}

type People = string | (Addr | { name?: string | null; address: string })[]
const people = (p?: People) => (p === undefined ? "" : typeof p === "string" ? p : formatAddrs(p))

/**
 * 작성 패널을 연다 — 옴니스 채팅의 메일 초안 카드 「고쳐 쓰기」 가 부르는 입구(lib/mail/draft.ts 의 MailDraft 를 그대로 넘겨도 된다).
 * 받는 사람 · 참조 · 숨은참조는 「이름 <주소>, 주소」 문자열이나 주소 목록. 첨부는 이미 올린 옴니스 파일(scope=private, 본인 것) —
 * MailDraft.files 의 { id, name, size }. 답장(kind "reply" + threadId · messageId · all)은 인용을 서버가 붙인다.
 * 메일 탭을 쓰는 사람(useCurrentUser().mail)에게만 패널이 뜬다.
 *
 *   import { openMailCompose } from "@/components/mail/compose-store"
 *   openMailCompose({ to: draft.to, cc: draft.cc, subject: draft.subject, text: draft.text, attachments: draft.files })
 *   openMailCompose({ ...draft, attachments: draft.files })            // 답장 초안
 */
export function openMailCompose(
  init: {
    kind?: "new" | "reply"
    threadId?: string
    messageId?: string
    all?: boolean
    to?: People
    cc?: People
    bcc?: People
    subject?: string
    text?: string
    attachments?: { id: string; name: string; size: number }[]
  } = {},
) {
  const reply = init.kind === "reply" && !!init.threadId
  openDraft(
    emptyDraft({
      kind: reply ? (init.all ? "all" : "reply") : "new",
      ...(reply ? { threadId: init.threadId, messageId: init.messageId, serverQuote: true } : {}),
      to: people(init.to),
      cc: people(init.cc),
      bcc: people(init.bcc),
      subject: init.subject ?? "",
      text: init.text ?? "",
      files: (init.attachments ?? []).map((f) => ({ fileId: f.id, name: f.name, size: f.size })),
    }),
  )
}
