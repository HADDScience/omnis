import { Skeleton } from "@/components/ui/skeleton"
import { Header } from "@/components/layout/header"

/**
 * 업무 목록은 칸반 보드다. 세로 카드가 아니라 가로로 늘어선 열을 그린다.
 * 제목줄(「내 업무 ▾」 · 진척도)과 툴바 한 줄(건수 · 필터 · 보기 토글) 아래 보드 — 실제 화면과 줄 수를 맞춘다.
 */
export default function Loading() {
  return (
    <>
      {/* 틀(제목줄)은 진짜를 바로 — 범위 이름 · 진척도 · 보드만 스켈레톤 */}
      <Header
        lead={<Skeleton className="h-4 w-16" />}
        besideNav={<Skeleton className="h-8 w-28 rounded-full [@media(pointer:coarse)]:h-10" />}
      />
      <div className="flex items-center gap-2 px-4 pt-3 pb-1">
        <Skeleton className="h-4 w-10" />
        <Skeleton className="h-6 w-14 rounded-full" />
        <Skeleton className="ml-auto h-8 w-40 rounded-md" />
        <Skeleton className="h-8 w-20 rounded-md" />
      </div>
      <div className="px-3 pt-2 md:px-4">
        <div className="grid grid-cols-4 gap-1.5 py-1.5 md:hidden">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-11 rounded-md" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
          {[0, 1, 2, 3].map((col) => (
            <div key={col} className={col > 0 ? "hidden md:block" : ""} style={{ opacity: 1 - col * 0.18 }}>
              <div className="mb-2 hidden items-center gap-2 md:flex">
                <Skeleton className="h-2 w-2 rounded-full" />
                <Skeleton className="h-3.5 w-16" />
                <Skeleton className="ml-auto h-3 w-6" />
              </div>
              <div className="flex flex-col gap-2">
                {Array.from({ length: 4 - col }).map((_, i) => (
                  <div key={i} className="rounded-xl border bg-card p-3">
                    <Skeleton className="h-3.5 w-[85%]" />
                    <Skeleton className="mt-2 h-2.5 w-[60%]" />
                    <div className="mt-2.5 flex items-center gap-1.5">
                      <Skeleton className="h-4 w-4 rounded-full" />
                      <Skeleton className="h-4 w-20 rounded-md" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
