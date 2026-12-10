// 회의록 화면(/omnis/meetings)의 거르기 칸 · 목록 · 스켈레톤. 서버에서 그린다 — 거르기는 주소(GET 폼)로 바뀐다.
// 틀(제목 · 거르기 칸)은 데이터 없이 바로 그리고, 목록만 Suspense 스켈레톤으로 기다린다(loading.tsx 도 같은 틀).
import Link from "next/link"
import { Skeleton } from "@/components/ui/skeleton"
import { MEETING_KINDS, MEETING_KIND_LABEL } from "@/lib/schemas/meeting-note"
import type { MeetingFilter, MeetingListItem } from "@/lib/meeting-notes-view"
import { cn } from "@/lib/utils"

const FIELD = "touch-target h-9 min-w-0 rounded-lg border bg-background/70 px-2.5 text-[13px] outline-none focus:border-border-strong"

/** 종류 · 기간 · 쓴 사람 · 검색. 사람 목록이 아직 없으면(loading) 칸만 그린다 */
export function MeetingFilters({ f, authors }: { f: MeetingFilter | null; authors: { id: string; name: string }[] }) {
  return (
    <form action="/omnis/meetings" role="search" aria-label="회의록 거르기" className="glass mb-4 flex flex-wrap items-center gap-2 rounded-2xl p-2.5">
      <input
        name="q"
        defaultValue={f?.q ?? ""}
        placeholder="제목 · 기관 · 참고할 점 · 본문"
        aria-label="회의록 검색"
        className={cn(FIELD, "w-full flex-1 basis-56 rounded-full px-3.5")}
      />
      <select name="kind" defaultValue={f?.kind ?? ""} aria-label="종류" className={FIELD}>
        <option value="">모든 종류</option>
        {MEETING_KINDS.map((k) => (
          <option key={k} value={k}>
            {MEETING_KIND_LABEL[k]}
          </option>
        ))}
      </select>
      <input type="date" name="from" defaultValue={f?.from ?? ""} aria-label="시작일" className={FIELD} />
      <span className="text-[12px] text-muted-foreground">~</span>
      <input type="date" name="to" defaultValue={f?.to ?? ""} aria-label="종료일" className={FIELD} />
      <select name="author" defaultValue={f?.author ?? ""} aria-label="쓴 사람" className={FIELD}>
        <option value="">모든 사람</option>
        {authors.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
      <button type="submit" className="glass-pill touch-target h-9 rounded-full px-4 text-[13px] font-semibold">
        찾기
      </button>
    </form>
  )
}

const ROW = "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 px-4 py-3 md:grid-cols-[150px_110px_minmax(0,1fr)_130px_140px_80px_64px] md:items-center"

function Head() {
  return (
    <div className={cn(ROW, "hidden border-b py-2 text-[12px] font-medium text-muted-foreground md:grid")} role="row">
      <span>일시</span>
      <span>종류</span>
      <span>제목</span>
      <span>장소</span>
      <span>상대 기관</span>
      <span>쓴 사람</span>
      <span>기사화</span>
    </div>
  )
}

export function MeetingList({ items, f, more }: { items: MeetingListItem[]; f: MeetingFilter; more: boolean }) {
  const page = (n: number) => {
    const p = new URLSearchParams()
    for (const k of ["q", "kind", "from", "to", "author"] as const) if (f[k]) p.set(k, f[k]!)
    if (n > 1) p.set("page", String(n))
    const qs = p.toString()
    return `/omnis/meetings${qs ? `?${qs}` : ""}`
  }
  if (!items.length && f.page === 1)
    return <p className="rounded-2xl border bg-card px-4 py-10 text-center text-[13px] text-muted-foreground">조건에 맞는 회의록이 없습니다.</p>
  return (
    <>
      <div className="overflow-hidden rounded-2xl border bg-card" role="table" aria-label="회의록 목록" data-meeting-list>
        <Head />
        {items.map((m) => (
          <Link key={m.id} href={`/omnis/meetings/${m.id}`} role="row" data-meeting-row={m.id} className={cn(ROW, "border-b text-[13px] last:border-b-0 hover:bg-muted/50")}>
            <span className="order-2 col-span-2 text-[12px] text-muted-foreground md:order-none md:col-span-1 md:text-[13px] md:text-foreground">{m.when}</span>
            <span className="order-3 col-span-2 text-[12px] text-muted-foreground md:order-none md:col-span-1">{m.kindLabel}</span>
            <span className="order-1 truncate font-semibold md:order-none">{m.title}</span>
            <span className="hidden truncate md:block">{m.place ?? "—"}</span>
            <span className="hidden truncate md:block">{m.orgText ?? "—"}</span>
            <span className="order-1 text-[12px] text-muted-foreground md:order-none md:text-[13px] md:text-foreground">{m.author}</span>
            <span className="hidden md:block" data-meeting-press>
              {m.pressLabel}
            </span>
          </Link>
        ))}
      </div>
      {(more || f.page > 1) && (
        <nav aria-label="쪽" className="mt-3 flex justify-center gap-2 text-[13px]">
          {f.page > 1 && (
            <Link href={page(f.page - 1)} className="glass-pill rounded-full px-3 py-1.5">
              이전
            </Link>
          )}
          {more && (
            <Link href={page(f.page + 1)} className="glass-pill rounded-full px-3 py-1.5">
              다음
            </Link>
          )}
        </nav>
      )}
    </>
  )
}

export function MeetingListSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border bg-card" aria-busy="true" data-meeting-list-skeleton>
      <Head />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className={cn(ROW, "border-b last:border-b-0")} style={{ opacity: 1 - i * 0.13 }}>
          <Skeleton className="h-4 w-28" />
          <Skeleton className="hidden h-4 w-16 md:block" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="hidden h-4 w-20 md:block" />
          <Skeleton className="hidden h-4 w-24 md:block" />
          <Skeleton className="hidden h-4 w-12 md:block" />
          <Skeleton className="hidden h-4 w-8 md:block" />
        </div>
      ))}
    </div>
  )
}
