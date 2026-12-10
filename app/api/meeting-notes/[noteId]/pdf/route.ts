// 회의록 한 건 PDF 내려받기 — 회사 회의록 한글 서식의 표 모양(lib/meeting-note-pdf.ts). 만든 PDF 는 저장하지 않는다.
// 권한은 화면과 같다: 옴니스 코어 읽기 층(get_object 와 같은 canSeeRow). 못 보는 회의록은 없는 것과 같은 404.
import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { fileResponseHeaders } from "@/lib/file-serving"
import { packFonts } from "@/lib/hr/interview-pack-server"
import { buildMeetingPdf, meetingPdfName } from "@/lib/meeting-note-pdf"
import { getMeetingNote } from "@/lib/meeting-notes-view"
import { viewerForUser } from "@/lib/objects/viewer"

interface Props {
  params: Promise<{ noteId: string }>
}

export async function GET(_req: Request, { params }: Props) {
  const session = await auth()
  if (!session?.user?.id) return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  const { noteId } = await params
  const note = await getMeetingNote(await viewerForUser(session.user.id), noteId)
  if (!note) return NextResponse.json({ error: "회의록을 찾을 수 없습니다" }, { status: 404 })

  const [fonts, company] = await Promise.all([packFonts(), prisma.companyProfile.findFirst({ select: { nameKo: true } })])
  const pdf = await buildMeetingPdf(
    {
      title: note.title,
      project: note.taskTitle,
      author: note.author,
      when: note.when,
      place: note.place,
      kindLabel: note.kindLabel,
      pressLabel: note.pressLabel,
      orgText: note.orgText,
      people: note.people,
      agenda: note.agenda,
      takeaways: note.takeaways,
    },
    fonts,
    { company: company?.nameKo ?? "" },
  )
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      ...fileResponseHeaders({ mimeType: "application/pdf", name: meetingPdfName(note.startsAt, note.title), attachment: true }),
      "Content-Length": String(pdf.length),
      "Cache-Control": "private, no-store",
    },
  })
}
