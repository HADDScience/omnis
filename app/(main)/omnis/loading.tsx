import { Skeleton } from "@/components/ui/skeleton"
import { Header } from "@/components/layout/header"
import { TableSkeleton } from "@/components/omnis/company-info"

/**
 * 회사 정보 탭(/omnis) — 머리는 바로, 유형 칩 · 표는 스켈레톤.
 * 유형 칩은 보는 사람마다 다르다(못 보는 유형은 이름도 보이지 않는다) — 그래서 진짜를 미리 그리지 않는다.
 * 따로 스켈레톤이 없는 /omnis 아래 화면(카드 상세 등)도 이걸 받는다.
 */
export default function Loading() {
  return (
    <>
      <Header title="회사 정보" />
      <div className="h-full overflow-auto">
        <div className="mx-auto flex max-w-[1200px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8">
          <div className="flex flex-wrap gap-1.5">
            {[56, 48, 40, 56, 40, 48, 64, 40, 56, 72, 64, 48, 56].map((w, i) => (
              <Skeleton key={i} className="h-8 rounded-full" style={{ width: w }} />
            ))}
          </div>
          <TableSkeleton />
        </div>
      </div>
    </>
  )
}
