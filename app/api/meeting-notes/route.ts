// 회의록 올리기(2026-12-09, M1) — 채팅 ＋ 메뉴 「회의록」 시트가 부른다. 그 방에 글 한 개 + MeetingNote 한 행.
// 사진 · 파일은 시트가 먼저 /api/files(1:1 · 단톡은 scope=private)로 올려 받은 id 다. 규칙: lib/meeting-notes.ts
import { after, NextRequest, NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { runTaskRebuild } from "@/lib/chat-post"
import { createMeetingNote } from "@/lib/meeting-notes"
import { CreateMeetingNoteSchema } from "@/lib/schemas/meeting-note"
import { collectAfterPost, collectOn } from "@/lib/objects/collect"

export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })

  const parsed = CreateMeetingNoteSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "잘못된 회의록입니다" }, { status: 400 })

  const result = await createMeetingNote({ id: session.user.id, name: session.user.name ?? "" }, parsed.data)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  // 업무 스레드에 쓴 회의록은 채팅 글과 같이 응답 뒤에 업무 카드를 다시 정리한다
  const rebuild = result.rebuild
  if (rebuild) after(() => runTaskRebuild(rebuild))
  // 글마다 처리(옴니스 코어 C2) — 전사방 글만, OMNIS_COLLECT 가 off(기본)면 아무것도 걸지 않는다(채팅 글 API 와 같다)
  if (result.company && (await collectOn())) after(() => collectAfterPost(result.messageId))
  return NextResponse.json({ id: result.noteId, messageId: result.messageId }, { status: 201 })
}
