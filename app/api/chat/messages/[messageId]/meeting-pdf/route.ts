// 전달한 회의록 글의 PDF — 전달한 때의 내용(ChatMessageForward.meeting)으로 만든다. 만든 PDF 는 저장하지 않는다.
// 권한은 이 글을 읽을 수 있는가 하나다. 원래 회의록(/api/meeting-notes/[id]/pdf · 회의록 화면)의 권한은 그대로다. 업무 이름은 싣지 않는다
import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { messageWhereFor } from "@/lib/access/where"
import { authWithIntern as auth } from "@/lib/auth"
import type { ForwardedMeeting } from "@/lib/chat-forward-rules"
import { prisma } from "@/lib/db"
import { fileResponseHeaders } from "@/lib/file-serving"
import { packFonts } from "@/lib/hr/interview-pack-server"
import { buildMeetingPdf, meetingPdfName } from "@/lib/meeting-note-pdf"

interface Props {
  params: Promise<{ messageId: string }>
}

export async function GET(_req: Request, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return apiError(401, "인증 필요")
  const { messageId } = await params
  const row = await prisma.chatMessage.findFirst({
    where: { AND: [{ id: messageId, deletedAt: null }, await messageWhereFor(session.user.id)] },
    select: { forward: { select: { meeting: true } } },
  })
  const m = row?.forward?.meeting as unknown as ForwardedMeeting | null | undefined
  if (!m) return apiError(404, "회의록을 찾을 수 없습니다")

  const [fonts, company] = await Promise.all([packFonts(), prisma.companyProfile.findFirst({ select: { nameKo: true } })])
  const { title, when, place, kindLabel, pressLabel, orgText, agenda, takeaways } = m.card
  const pdf = await buildMeetingPdf(
    { title, project: null, author: m.author, when, place, kindLabel, pressLabel, orgText, people: m.people, agenda, takeaways },
    fonts,
    { company: company?.nameKo ?? "" },
  )
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      ...fileResponseHeaders({ mimeType: "application/pdf", name: meetingPdfName(m.startsAt, title), attachment: true }),
      "Content-Length": String(pdf.length),
      "Cache-Control": "private, no-store",
    },
  })
}
