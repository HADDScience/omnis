import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { apiError, parseJson } from "@/lib/api"
import { answerMark } from "@/lib/objects/collect/marks"

export const runtime = "nodejs"

const AnswerSchema = z.object({
  messageId: z.string().min(1).max(100),
  answer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("confirm") }),
    z.object({ kind: z.literal("reject") }),
    z.object({ kind: z.literal("undo") }),
    z.object({ kind: z.literal("fix"), fields: z.array(z.object({ key: z.string().max(40), value: z.string().max(300) })).max(10) }),
  ]),
})

/**
 * 옴니스 코어 C3 — 카드 단추(맞아요 · 고치기 · 아니에요)와 바뀐 줄의 되돌리기. 무엇을 어디에 남기는지는 lib/objects/collect/marks.ts 머리말.
 * POST { messageId, answer: { kind: "confirm" | "reject" | "undo" } | { kind: "fix", fields: [{ key, value }] } } → { ok, text }
 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const body = await parseJson(req)
  if (!body) return apiError(400, "잘못된 JSON 요청")
  const parsed = AnswerSchema.safeParse(body)
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const r = await answerMark(session.user.id, parsed.data.messageId, parsed.data.answer)
  return r.ok ? NextResponse.json(r) : apiError(r.status, r.error)
}
