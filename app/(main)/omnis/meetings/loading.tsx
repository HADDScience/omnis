import { Header } from "@/components/layout/header"
import { MeetingFilters, MeetingListSkeleton } from "@/components/meetings/meeting-list"

/** 틀(머리줄 · 제목 · 거르기 칸)은 진짜를 바로 — 목록만 스켈레톤 */
export default function Loading() {
  return (
    <>
      <Header crumbs={["HADD DB", "회의록"]} />
      <div className="mx-auto w-full max-w-[1100px] px-4 py-6 sm:px-6">
        <h1 className="mb-3 text-[18px] font-bold tracking-[-0.02em]">회의록</h1>
        <MeetingFilters f={null} authors={[]} />
        <MeetingListSkeleton />
      </div>
    </>
  )
}
