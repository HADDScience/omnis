import { Suspense } from "react"
import Link from "next/link"
import { Header } from "@/components/layout/header"
import { prisma } from "@/lib/db"
import { auth } from "@/lib/auth"
import { CreateCardDialog } from "@/components/omnis/create-card-dialog"
import { FieldDefs, FilterForm, ObjectTable, TableSkeleton, TypeHead, TypePicker } from "@/components/omnis/company-info"
import { browseFields, browseList, browseTypes, type ReadCtx } from "@/lib/objects/read"
import { prismaObjectStore } from "@/lib/objects/store"
import { viewerForUser } from "@/lib/objects/viewer"
import { MEETING_SCREEN, defaultType, parseBrowseQuery, type BrowseQuery } from "@/lib/company-info"

export const dynamic = "force-dynamic"

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/** 다른 화면으로 가는 입구 — 유형이 아닌 회사 자료(회사 기본정보 · 시장기업 · 인력)와 질문 · 엮인 것 · 제안 */
const MORE: { href: string; label: string; admin?: boolean }[] = [
  { href: "/omnis/company", label: "기본정보 · 재무" },
  { href: "/omnis/market", label: "시장기업" },
  { href: "/omnis/staff", label: "인력", admin: true },
  { href: "/omnis/context", label: "엮인 것" },
  { href: "/omnis/ask", label: "질문" },
  { href: "/proposals", label: "AI 제안" },
]

/**
 * 회사 정보 탭 — 옴니스 코어에 등록된 모든 유형을 유형 정의의 칸 그대로 본다(유형 고르기 → 목록 → 한 건 상세).
 * 권한 · 공개 범위는 읽기 층(lib/objects/read.ts browse*)이 본다 — MCP 의 describe_type · list_objects · get_object 와 같은 길.
 * 틀(머리 · 유형 · 거르기)은 바로, 목록만 Suspense 로 늦게.
 */
export default async function CompanyInfoPage({ searchParams }: Props) {
  const session = await auth()
  const userId = session?.user?.id as string
  const isAdmin = (session?.user as { role?: string } | undefined)?.role === "ADMIN"
  const asked = parseBrowseQuery(await searchParams)
  const ctx: ReadCtx = { viewer: await viewerForUser(userId), store: prismaObjectStore }
  const types = browseTypes(ctx)
  const type = asked.type ?? defaultType(types.map((t) => t.key))
  const q: BrowseQuery = { ...asked, type }
  const meta = type ? browseFields(ctx, type) : null

  return (
    <>
      <Header title="회사 정보" />
      <div className="h-full overflow-auto">
        <div className="mx-auto flex max-w-[1200px] flex-col gap-4 px-4 pb-16 pt-6 sm:px-8">
          <TypePicker types={types} current={type} q={q} />
          <nav aria-label="다른 화면" className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-muted-foreground">
            {MORE.filter((m) => !m.admin || isAdmin).map((m) => (
              <Link key={m.href} href={m.href} className="hover:text-foreground">{m.label}</Link>
            ))}
          </nav>
          {!meta ? (
            <p className="glass rounded-2xl p-4 text-[13px] text-muted-foreground">그 유형이 없습니다.</p>
          ) : meta.type.key === "meeting" ? (
            <Link href={MEETING_SCREEN} className="glass rounded-2xl p-4 text-[13px] hover:bg-foreground/[0.03]">회의록 화면으로</Link>
          ) : (
            <>
              <TypeHead type={meta.type} />
              <FieldDefs fields={meta.fields} />
              <FilterForm fields={meta.fields} q={q} />
              <Suspense key={JSON.stringify(q)} fallback={<TableSkeleton />}>
                <TableSection ctx={ctx} q={q} />
              </Suspense>
            </>
          )}
        </div>
      </div>
      {type === "card" && <CardDialog />}
    </>
  )
}

async function TableSection({ ctx, q }: { ctx: ReadCtx; q: BrowseQuery }) {
  const r = await browseList({ type: q.type, filters: q.filters, sort: q.sort ?? undefined, cursor: q.cursor, limit: 50 }, ctx)
  if (!r.ok) return <p className="glass rounded-2xl p-4 text-[13px] text-destructive">{r.error}</p>
  return <ObjectTable type={r.type} fields={r.fields} rows={r.rows} q={q} sort={r.sort} skip={r.skip} next={r.next} />
}

async function CardDialog() {
  const categories = await prisma.omnisCategory.findMany({ orderBy: { sortOrder: "asc" }, select: { id: true, name: true, icon: true } })
  return <CreateCardDialog categories={categories} />
}
