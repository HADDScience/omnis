import { after, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { sendDraftCard } from "@/lib/agent/mail-send"

export const runtime = "nodejs"
export const maxDuration = 60

/** 옴니스 메일 초안 카드의 「보내기」 — 사람이 누른 요청만 온다. 본문 없음(초안은 서버가 카드에서 읽는다) */
export async function POST(_req: Request, { params }: { params: Promise<{ stepId: string }> }) {
  const { stepId } = await params
  const r = await sendDraftCard(stepId, (fn) => after(fn))
  if (!r.ok) return apiError(r.status, r.error)
  return NextResponse.json({ ok: true })
}
