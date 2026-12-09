import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { budgetGate } from "@/lib/ai-budget"
import { callGemini } from "@/lib/ai"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { demoStorageBlocked } from "@/lib/demo"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { meetingRoomAccess } from "@/lib/meeting-notes"
import {
  EMPTY_MEETING_DRAFT,
  MEETING_DRAFT_SCHEMA,
  fallbackMeetingDraft,
  groundMeetingDraft,
  meetingCommandBody,
  meetingDraftPrompt,
  type MeetingDraft,
} from "@/lib/meeting-draft"

export const runtime = "nodejs"
export const maxDuration = 60

const Body = z.object({
  roomId: z.string().min(1).max(64),
  /** 「/회의록 …」 그대로, 또는 명령을 뗀 글 */
  text: z.string().max(8000),
})

const seoulToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)

/**
 * /회의록 명령 — 채팅에 자유롭게 쓴 글을 회의록 칸으로 나눈 초안을 돌려준다. 저장하지 않는다.
 * 화면은 이 초안으로 회의록 시트를 미리보기까지 채운 채 열고, 사람이 확인 · 고친 뒤 POST /api/meeting-notes 로 올린다 — ＋ 메뉴 「회의록」 과 같은 저장 길이다.
 * 원문에 없는 값은 버린다(lib/meeting-draft.ts groundMeetingDraft). AI 를 못 쓰면 규칙 나누기(fallbackMeetingDraft)로 돌려준다(_fallback).
 * AI 비용은 쓴 사람 몫 — 사람별 하루 · 월 상한(lib/ai-budget.ts budgetGate)을 넘으면 429.
 * 데모 배포본에서는 회의록(파일 저장)이 없어 막는다 — ＋ 메뉴 「회의록」 과 같은 범위(lib/demo.ts).
 */
export async function POST(req: Request) {
  const session = await auth()
  const user = session?.user
  if (!user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const blocked = demoStorageBlocked()
  if (blocked) return blocked

  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: "요청 형식이 올바르지 않습니다" }, { status: 400 })
  const { roomId, text } = parsed.data

  const access = await meetingRoomAccess(roomId, user.id)
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

  // 고를 수 있는 사람 — 1:1 · 단톡은 그 방 참여자, 전사방은 재직 중인 사내 사람(시트의 참석자 목록과 같다)
  const people = access.people
    ? access.people.members.map((m) => ({ id: m.id, name: m.name }))
    : await prisma.user.findMany({ where: { id: { not: SYSTEM_USER_ID }, ...ACTIVE_MEMBER_WHERE }, select: { id: true, name: true }, orderBy: { name: "asc" } })

  const body = meetingCommandBody(text) ?? text.trim()
  const today = seoulToday()
  const reply = (draft: MeetingDraft, fallback?: string) =>
    NextResponse.json({ draft, ...(fallback ? { _fallback: true, message: fallback } : {}) }, { headers: { "cache-control": "no-store" } })

  if (!body) return reply(EMPTY_MEETING_DRAFT)
  if (!process.env.GEMINI_API_KEY) return reply(fallbackMeetingDraft(body, people, today), "AI 없이 머리말 · 목록만 나눴어요")

  const gate = await budgetGate(user.id)
  if (gate) return NextResponse.json({ error: gate.error, budget: gate.budget }, { status: gate.status })

  try {
    const raw = await callGemini(meetingDraftPrompt(body, people, today), "structureMeeting", user.id, 0.1, {
      schema: MEETING_DRAFT_SCHEMA,
      thinkingLevel: "MINIMAL",
      maxOutputTokens: 4096,
    })
    return reply(groundMeetingDraft(JSON.parse(raw), body, people, today))
  } catch (err) {
    console.error("[ai/structure-meeting] 나누기 실패 — 규칙 나누기로", { userId: user.id, err: err instanceof Error ? err.message : String(err) })
    return reply(fallbackMeetingDraft(body, people, today), "AI 가 나누지 못해 머리말 · 목록만 나눴어요")
  }
}
