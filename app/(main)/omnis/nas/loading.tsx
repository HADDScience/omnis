import { Header } from "@/components/layout/header"
import { CardListSkeleton } from "@/components/ui/page-skeleton"

/**
 * 시놀로지 — 틀(머리줄)은 진짜를 바로, 폴더 목록만 스켈레톤(page.tsx 와 같은 여백).
 * 따로 없을 때는 /omnis 의 HADD DB 첫 화면 스켈레톤을 받아 모양이 달랐다
 */
export default function Loading() {
  return (
    <>
      <Header crumbs={["HADD DB", "사내 자료 (시놀로지)"]} />
      <div className="flex flex-1 flex-col overflow-hidden p-4" aria-busy="true">
        <CardListSkeleton count={8} lines={1} />
      </div>
    </>
  )
}
