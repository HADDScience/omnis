import { NextRequest, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { parseSavedDraft } from "@/lib/mail/compose-draft"
import { listDrafts, saveDraft } from "@/lib/mail/imap-draft-server"

export const runtime = "nodejs"
export const maxDuration = 60

/** 임시보관함 목록 — 웍스 IMAP 임시보관함을 그대로 읽는다(최근 50통) */
export async function GET() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const r = await listDrafts(me.id)
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json({ drafts: r.value }, { headers: { "Cache-Control": "no-store" } })
}

/** 임시보관 저장 — { draft, replaceUid? }. 작성 창을 닫을 때 화면이 부른다 */
export async function POST(req: NextRequest) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const body = (await req.json().catch(() => null)) as { draft?: unknown; replaceUid?: unknown } | null
  const parsed = parseSavedDraft(JSON.stringify({ draft: body?.draft }))
  if (!parsed) return apiError(400, "잘못된 요청입니다")
  const replaceUid = typeof body?.replaceUid === "number" && Number.isInteger(body.replaceUid) && body.replaceUid > 0 ? body.replaceUid : undefined
  const r = await saveDraft(me.id, me.name, parsed.draft, replaceUid)
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json(r.value)
}
