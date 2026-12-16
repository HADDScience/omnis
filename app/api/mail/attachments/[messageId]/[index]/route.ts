import { NextRequest } from "next/server"
import sharp from "sharp"
import { apiError } from "@/lib/api"
import { safeInlineType } from "@/lib/file-serving"
import { mailUser } from "@/lib/mail/guard"
import { getAttachment } from "@/lib/mail/service"
import { thumbPlan, thumbWidth } from "@/lib/thumb"

export const runtime = "nodejs"

/**
 * 첨부 받기 — 열 때 IMAP 에서 원문을 받아 꺼낸다.
 * ?inline=1 — 그 자리에서 그릴 수 있는 그림(PNG · JPEG · GIF · WebP)이면 내려받지 않고 연다(본문 안 이미지 · 사진 뷰어)
 * ?w=240 — 썸네일. PNG · JPEG · WebP 를 그 폭(단계로 올림)의 WebP 로 줄인다. 줄일 수 없으면 원본
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ messageId: string; index: string }> }) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const { messageId, index } = await params
  const file = await getAttachment(me.id, messageId, Number(index))
  if (!file) return apiError(404, "찾을 수 없습니다")
  const sp = req.nextUrl.searchParams
  const inlineType = sp.get("inline") === "1" || sp.get("w") ? safeInlineType(file.contentType, file.filename) : null
  const image = inlineType?.startsWith("image/") ? inlineType : null
  // 메일 원문은 바뀌지 않는다(같은 UID) — 썸네일 격자를 다시 열 때 다시 받지 않게 잠깐 둔다
  const cache = image ? "private, max-age=3600" : "private, no-store"
  const w = Number(sp.get("w"))
  if (image && w > 0 && thumbPlan({ mimeType: image, name: file.filename, size: file.content.length }) === "webp") {
    try {
      const out = await sharp(file.content).rotate().resize(thumbWidth(w), thumbWidth(w), { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer()
      return new Response(new Uint8Array(out), { headers: { "Content-Type": "image/webp", "Cache-Control": cache, "X-Content-Type-Options": "nosniff" } })
    } catch {
      // 깨진 그림 — 아래에서 원본을 그대로 준다(화면은 파일 칸으로 바꾼다)
    }
  }
  return new Response(new Uint8Array(file.content), {
    headers: {
      "Content-Type": image ?? file.contentType,
      "Content-Disposition": `${image ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff",
    },
  })
}
