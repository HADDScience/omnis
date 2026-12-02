import { Skeleton } from "@/components/ui/skeleton"
import { Header } from "@/components/layout/header"

/**
 * 아카이브(HADD DB) 첫 화면: 가운데 제목 · 회사 자료 타일 넷 · 검색 · 카드 목록.
 * 따로 스켈레톤이 없는 /omnis 아래 화면(카드 상세 등)도 이걸 받는다 — 탭을 옮긴 순간 빈 화면보다 낫다.
 */
export default function Loading() {
  return (
    <>
      {/* 틀은 진짜를 바로 — 머리줄 · 가운데 제목은 데이터가 필요 없다(components/omnis/hadd-db-landing.tsx 와 같은 자리 · 여백).
          카드 수 줄 · 회사 자료 타일 · 카드 목록만 스켈레톤 */}
      <Header title="HADD DB" />
      <div className="h-full overflow-auto">
      <div className="mx-auto flex max-w-[960px] flex-col items-stretch gap-4 px-4 pb-16 pt-8 sm:px-8 md:px-12 md:pt-12">
        <div className="mb-2 text-center">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">HADD DB</div>
          <h1 className="my-2 text-[24px] font-bold tracking-[-0.03em] sm:text-[32px]">회사가 쌓아 온 것, 한자리에.</h1>
          <Skeleton className="mx-auto h-[21px] w-28" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="rounded-xl border bg-card p-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="mt-2 h-5 w-28" />
              <Skeleton className="mt-2 h-3 w-36 max-w-full" />
            </div>
          ))}
        </div>
        <Skeleton className="h-10 w-full rounded-full" />
        <div className="flex flex-wrap gap-2">
          {[40, 64, 56, 64, 72].map((w, i) => (
            <Skeleton key={i} className="h-7 rounded-full" style={{ width: w }} />
          ))}
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border bg-card p-4" style={{ opacity: 1 - i * 0.2 }}>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="mt-2 h-3 w-full" />
          </div>
        ))}
      </div>
      </div>
    </>
  )
}
