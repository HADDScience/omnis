import { Skeleton } from "@/components/ui/skeleton"
import { CardListSkeleton } from "@/components/ui/page-skeleton"

/**
 * 지식재산권 — 틀(머리줄 · 아카이브 띠)은 layout 의 AppShell 이 진짜로 바로 그린다. 여기는 그 안의 내용 자리만 스켈레톤.
 * 이 경계가 없으면 미리 불러올 것이 없어, 누른 뒤 서버 응답이 올 때까지 앞 화면에 멈춰 있었다.
 * 맞춤 화면(IP) 내용은 바꾸지 않았다 — 경계 · 스켈레톤만 더했다
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="flex items-baseline gap-3">
        <Skeleton className="h-6 w-48" />
      </div>
      <div className="flex gap-1.5 overflow-hidden">
        {[56, 64, 64, 64].map((w, i) => (
          <Skeleton key={i} className="h-8 shrink-0 rounded-full" style={{ width: w }} />
        ))}
      </div>
      <CardListSkeleton count={6} lines={2} />
    </div>
  )
}
