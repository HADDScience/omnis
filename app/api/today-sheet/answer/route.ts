import { after, NextResponse } from "next/server"

import { runTaskRebuild } from "@/lib/chat-post"
import { answerItem } from "@/lib/today/deck"
import { bad, jsonBody, todayUser } from "@/lib/today/http"

export const runtime = "nodejs"
// 응답 뒤 AI 재구성(after)이 이 함수 수명 안에서 돈다 — app/api/chat/messages 와 같다
export const maxDuration = 60

/** 카드 안에서 답하기 — 그 업무 스레드에 내 글로. 담당자 알림 · AI 재구성이 채팅에서 쓴 글과 같이 따라간다 */
export async function POST(req: Request) {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  const body = await jsonBody(req)
  if (!body || typeof body.itemId !== "string" || typeof body.text !== "string")
    return bad("itemId, text 필수")
  const r = await answerItem(me, body.itemId, body.text)
  if (!r.ok) return bad(r.error, r.code)
  const job = r.rebuild
  if (job) after(async () => void (await runTaskRebuild(job)))
  return NextResponse.json({ messageId: r.messageId, taskId: r.taskId })
}
