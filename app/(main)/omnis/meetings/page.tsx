import type { Metadata } from "next"
import { Suspense } from "react"
import { notFound } from "next/navigation"
import { Header } from "@/components/layout/header"
import { MeetingFilters, MeetingList, MeetingListSkeleton } from "@/components/meetings/meeting-list"
import { auth } from "@/lib/auth"
import { listMeetingNotes, meetingAuthors, readMeetingFilter, type MeetingFilter } from "@/lib/meeting-notes-view"
import { viewerForUser } from "@/lib/objects/viewer"

export const metadata: Metadata = { title: "회의록 · HADD DB" }
export const dynamic = "force-dynamic"

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/** 목록 — 옴니스 코어 읽기 층으로 읽는다(list_objects 와 같은 권한). 거르기를 바꾸면 이 칸만 스켈레톤이 된다 */
async function Results({ f, userId }: { f: MeetingFilter; userId: string }) {
  const r = await listMeetingNotes(await viewerForUser(userId), f)
  if ("error" in r) notFound()
  return <MeetingList items={r.items} f={f} more={r.more} />
}

export default async function MeetingsPage({ searchParams }: Props) {
  const f = readMeetingFilter(await searchParams)
  const userId = (await auth())?.user?.id
  if (!userId) notFound()
  const authors = await meetingAuthors()
  return (
    <>
      <Header crumbs={["HADD DB", "회의록"]} />
      <div className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-6">
        <h1 className="mb-3 text-[18px] font-bold tracking-[-0.02em]">회의록</h1>
        <MeetingFilters f={f} authors={authors} />
        <Suspense key={JSON.stringify(f)} fallback={<MeetingListSkeleton />}>
          <Results f={f} userId={userId} />
        </Suspense>
      </div>
    </>
  )
}
