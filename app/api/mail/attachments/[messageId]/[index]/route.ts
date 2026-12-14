import { NextRequest } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { getAttachment } from "@/lib/mail/service"

export const runtime = "nodejs"

/** 첨부 받기 — 열 때 IMAP 에서 원문을 받아 꺼낸다 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ messageId: string; index: string }> }) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const { messageId, index } = await params
  const file = await getAttachment(me.id, messageId, Number(index))
  if (!file) return apiError(404, "찾을 수 없습니다")
  return new Response(new Uint8Array(file.content), {
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
