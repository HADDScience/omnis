import { notFound } from "next/navigation"
import { Header } from "@/components/layout/header"
import { auth } from "@/lib/auth"
import { ObjectDetail } from "@/components/omnis/company-info"
import { browseDetail } from "@/lib/objects/read"
import { prismaObjectStore } from "@/lib/objects/store"
import { viewerForUser } from "@/lib/objects/viewer"

export const dynamic = "force-dynamic"

interface Props {
  params: Promise<{ type: string; id: string }>
}

/** 회사 정보 탭 — 한 건 상세(모든 칸 · 연결 · 값 이력 · 근거). 못 보는 것과 없는 것은 같은 404 */
export default async function ObjectDetailPage({ params }: Props) {
  const { type, id } = await params
  const session = await auth()
  const userId = session?.user?.id as string
  const d = await browseDetail({ type: decodeURIComponent(type), id: decodeURIComponent(id) }, { viewer: await viewerForUser(userId), store: prismaObjectStore })
  if (!d.ok) notFound()
  return (
    <>
      <Header title="회사 정보" />
      <div className="h-full overflow-auto">
        <div className="mx-auto max-w-[960px] px-4 pb-16 pt-6 sm:px-8">
          <ObjectDetail d={d} />
        </div>
      </div>
    </>
  )
}
