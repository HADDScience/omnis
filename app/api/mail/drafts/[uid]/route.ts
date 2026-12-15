import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { deleteDraft, getDraft } from "@/lib/mail/imap-draft-server"

export const runtime = "nodejs"
export const maxDuration = 60

const uidOf = (s: string) => (/^\d{1,10}$/.test(s) ? Number(s) : null)

/** 임시보관 한 통 — 작성 창으로 다시 열 초안 */
export async function GET(_req: Request, ctx: { params: Promise<{ uid: string }> }) {
  const me = await mailUser()
  const uid = uidOf((await ctx.params).uid)
  if (!me || !uid) return apiError(404, "찾을 수 없습니다")
  const r = await getDraft(me.id, uid)
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json({ draft: r.value }, { headers: { "Cache-Control": "no-store" } })
}

/** 지운다 — 지운 초안을 돌려준다(화면의 「실행취소」 가 다시 저장한다) */
export async function DELETE(_req: Request, ctx: { params: Promise<{ uid: string }> }) {
  const me = await mailUser()
  const uid = uidOf((await ctx.params).uid)
  if (!me || !uid) return apiError(404, "찾을 수 없습니다")
  const r = await deleteDraft(me.id, uid)
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json({ draft: r.value })
}
