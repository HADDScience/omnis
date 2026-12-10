import type { Metadata } from "next"
import { Suspense } from "react"
import Link from "next/link"
import { notFound } from "next/navigation"
import { Header } from "@/components/layout/header"
import { MeetingDetailBody, MeetingDetailSkeleton } from "@/components/meetings/meeting-detail"
import { auth } from "@/lib/auth"
import { getMeetingNote } from "@/lib/meeting-notes-view"
import { viewerForUser } from "@/lib/objects/viewer"

export const metadata: Metadata = { title: "회의록 · HADD DB" }
export const dynamic = "force-dynamic"

interface Props {
  params: Promise<{ noteId: string }>
}

/** 상세 — get_object 와 같은 권한(못 보면 없는 것과 같은 404) */
async function Body({ noteId, userId }: { noteId: string; userId: string }) {
  const note = await getMeetingNote(await viewerForUser(userId), noteId)
  if (!note) notFound()
  return <MeetingDetailBody note={note} />
}

export default async function MeetingDetailPage({ params }: Props) {
  const { noteId } = await params
  const userId = (await auth())?.user?.id
  if (!userId) notFound()
  return (
    <>
      <Header crumbs={["HADD DB", "회의록"]} />
      <div className="mx-auto w-full max-w-[860px] px-4 py-6 sm:px-6">
        <Link href="/omnis/meetings" className="mb-3 inline-block text-[13px] text-muted-foreground hover:text-foreground">
          ← 회의록
        </Link>
        <Suspense fallback={<MeetingDetailSkeleton />}>
          <Body noteId={noteId} userId={userId} />
        </Suspense>
      </div>
    </>
  )
}
