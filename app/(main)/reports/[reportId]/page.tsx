import { prisma } from "@/lib/db"
import { notFound } from "next/navigation"
import { Header } from "@/components/layout/header"
import { ReportDetail } from "./report-detail"
import { authWithIntern as auth } from "@/lib/auth"
import { lastWeeklyPlace } from "@/lib/weekly-report-submit"
import { weeklyFormOf } from "@/lib/weekly-report-format"
import { redirectToLogin } from "@/lib/login-redirect"

interface Props {
  params: Promise<{ reportId: string }>
}

export default async function ReportDetailPage({ params }: Props) {
  const { reportId } = await params
  const session = await auth()
  if (!session?.user?.id) return redirectToLogin()

  const report = await prisma.weeklyReport.findFirst({
    where: { id: reportId, ownerId: session.user.id },
    include: { owner: { select: { id: true, name: true } } },
  })

  if (!report) notFound()
  const place = weeklyFormOf(report.content) ? await lastWeeklyPlace(session.user.id, report) : null

  return (
    <>
      <Header title={report.title} />
      <ReportDetail
        place={place}
        report={{
          ...report,
          weekStart: report.weekStart.toISOString(),
          weekEnd: report.weekEnd.toISOString(),
          createdAt: report.createdAt.toISOString(),
          updatedAt: report.updatedAt.toISOString(),
          submittedAt: report.submittedAt?.toISOString() ?? null,
        }}
      />
    </>
  )
}
