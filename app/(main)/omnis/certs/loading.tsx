import { Header } from "@/components/layout/header"
import { Skeleton } from "@/components/ui/skeleton"
import { CardListSkeleton } from "@/components/ui/page-skeleton"

/**
 * 인증 — 틀(머리줄 · 제목)은 진짜를 바로 그리고, 건수 · 단계 칩 · 목록만 스켈레톤(page.tsx 와 같은 자리 · 여백).
 * 따로 없을 때는 /omnis 의 HADD DB 첫 화면 스켈레톤을 받아 모양이 달랐다
 */
export default function Loading() {
  return (
    <>
      <Header crumbs={["HADD DB", "인증"]} />
      <div className="mx-auto w-full max-w-[1040px] px-4 py-6 sm:px-6" aria-busy="true">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h1 className="text-[18px] font-bold tracking-[-0.02em]">인증</h1>
          <Skeleton className="h-3.5 w-8" />
          <Skeleton className="ml-auto h-9 w-[132px] rounded-full" />
        </div>
        <div className="mb-2.5 flex gap-1.5 overflow-hidden pb-0.5">
          {[56, 64, 64, 64, 64].map((w, i) => (
            <Skeleton key={i} className="h-8 shrink-0 rounded-full" style={{ width: w }} />
          ))}
        </div>
        <CardListSkeleton count={6} lines={2} />
      </div>
    </>
  )
}
