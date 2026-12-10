import Link from "next/link"
import { Header } from "@/components/layout/header"
import { MeetingDetailSkeleton } from "@/components/meetings/meeting-detail"

export default function Loading() {
  return (
    <>
      <Header crumbs={["HADD DB", "회의록"]} />
      <div className="mx-auto w-full max-w-[860px] px-4 py-6 sm:px-6">
        <Link href="/omnis/meetings" className="mb-3 inline-block text-[13px] text-muted-foreground hover:text-foreground">
          ← 회의록
        </Link>
        <MeetingDetailSkeleton />
      </div>
    </>
  )
}
