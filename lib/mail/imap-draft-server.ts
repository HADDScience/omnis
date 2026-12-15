// 임시보관 — 웍스 IMAP 임시보관함을 읽고 쓴다. 서버 전용. 꼴은 lib/mail/imap-draft.ts
import { prisma } from "@/lib/db"
import { loadMailFiles } from "./attach-server"
import { credsOf } from "./service"
import { mailTransport } from "./transport"
import { buildDraftMime, DRAFT_LIMIT, parseDraftMime, type DraftSummary } from "./imap-draft"
import type { ComposeDraft, DraftFile } from "./compose-draft"

export type DraftResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }

const fail = (e: unknown): DraftResult<never> => {
  console.error("[mail:draft]", e instanceof Error ? e.message : e)
  return { ok: false, status: 502, error: "웍스 임시보관함에 닿지 못했습니다. 잠시 뒤 다시 시도해 주세요" }
}

export async function listDrafts(userId: string): Promise<DraftResult<DraftSummary[]>> {
  const creds = await credsOf(userId)
  if (!creds) return { ok: false, status: 404, error: "메일이 연결되어 있지 않습니다" }
  try {
    const msgs = await (await mailTransport()).drafts(creds, DRAFT_LIMIT)
    const out: DraftSummary[] = []
    for (const m of msgs) out.push({ uid: m.uid, ...(await parseDraftMime(m.source)).summary })
    return { ok: true, value: out }
  } catch (e) {
    return fail(e)
  }
}

/** 첨부 id 중 이 사람이 메일에 쓸 수 있는 것(본인만 보는 파일)만 — 이름 · 크기와 함께 */
async function ownFiles(userId: string, ids: string[]): Promise<DraftFile[]> {
  if (!ids.length) return []
  const rows = await prisma.file.findMany({ where: { id: { in: ids }, privateToUserId: userId }, select: { id: true, name: true, size: true } })
  return ids.flatMap((id) => rows.filter((r) => r.id === id).map((r) => ({ fileId: r.id, name: r.name, size: r.size })))
}

export async function getDraft(userId: string, uid: number): Promise<DraftResult<ComposeDraft>> {
  const creds = await credsOf(userId)
  if (!creds) return { ok: false, status: 404, error: "메일이 연결되어 있지 않습니다" }
  try {
    const raw = await (await mailTransport()).draftSource(creds, uid)
    if (!raw) return { ok: false, status: 404, error: "임시보관 메일을 찾을 수 없습니다" }
    const { draft, fileIds } = await parseDraftMime(raw)
    return { ok: true, value: { ...draft, files: await ownFiles(userId, fileIds), draftUid: uid } }
  } catch (e) {
    return fail(e)
  }
}

/** 저장 — replaceUid 가 있으면 그 통을 새 것으로 바꾼다. 첨부 실물을 못 읽으면 첨부 없이라도 남긴다(글을 잃지 않게) */
export async function saveDraft(userId: string, senderName: string, draft: ComposeDraft, replaceUid?: number): Promise<DraftResult<{ uid: number | null }>> {
  const creds = await credsOf(userId)
  if (!creds) return { ok: false, status: 404, error: "메일이 연결되어 있지 않습니다" }
  const files = await ownFiles(userId, draft.files.map((f) => f.fileId))
  const loaded = await loadMailFiles(userId, files.map((f) => f.fileId))
  try {
    const raw = await buildDraftMime({ name: senderName, address: creds.address }, { ...draft, files }, loaded.ok ? loaded.files : [])
    const uid = await (await mailTransport()).appendDraft(creds, raw, replaceUid)
    return { ok: true, value: { uid } }
  } catch (e) {
    return fail(e)
  }
}

/** 지운다 — 되살릴 수 있게 지운 초안을 돌려준다(화면의 「실행취소」 가 다시 저장한다) */
export async function deleteDraft(userId: string, uid: number): Promise<DraftResult<ComposeDraft | null>> {
  const creds = await credsOf(userId)
  if (!creds) return { ok: false, status: 404, error: "메일이 연결되어 있지 않습니다" }
  const got = await getDraft(userId, uid)
  if (!got.ok && got.status !== 404) return got
  try {
    await (await mailTransport()).deleteDraft(creds, uid)
    return { ok: true, value: got.ok ? { ...got.value, draftUid: undefined } : null }
  } catch (e) {
    return fail(e)
  }
}
