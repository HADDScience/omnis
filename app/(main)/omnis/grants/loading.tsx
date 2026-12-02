import { Skeleton } from "@/components/ui/skeleton"
import { Header } from "@/components/layout/header"
import { DecisionListSkeleton } from "@/components/grants/decision-skeletons"

/** 국가과제 — 제목 · 탭 둘 · 필터 칩 · 한 줄 목록의 모양 */
export default function Loading() {
  return (
    <>
      {/* 틀(머리줄 · 제목)은 진짜를 바로 — 건수가 붙는 탭과 목록만 스켈레톤 */}
      <Header crumbs={["HADD DB", "국가과제"]} />
      <div className="mx-auto w-full max-w-[1040px] px-4 py-6 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold tracking-[-0.02em]">국가과제</h1>
        </div>
        <div className="mb-4 flex gap-1.5">
          <Skeleton className="h-9 w-28 rounded-full" />
          <Skeleton className="h-9 w-28 rounded-full" />
        </div>
        <DecisionListSkeleton />
      </div>
    </>
  )
}
