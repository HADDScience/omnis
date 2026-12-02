import type { Metadata } from "next"
import { Header } from "@/components/layout/header"
import { ProposalInbox } from "@/components/proposals/proposal-inbox"

export const metadata: Metadata = {
  title: "AI 제안 · Omnis",
}

export const dynamic = "force-dynamic"

interface Props {
  searchParams: Promise<{ type?: string; status?: string }>
}

/** AI 제안 통합 목록(옴니스 코어 P7) — 연혁 후보와 지식 카드 갱신을 한 곳에서 판단한다 */
export default async function ProposalsPage({ searchParams }: Props) {
  const { type, status } = await searchParams
  return (
    <>
      <Header crumbs={["HADD DB", "AI 제안"]} />
      <div className="mx-auto w-full max-w-[760px] px-4 py-6">
        <h1 className="mb-3 text-[19px] font-semibold">AI 제안</h1>
        <ProposalInbox
          initialType={type === "record" || type === "card" ? type : ""}
          initialStatus={status === "decided" ? "decided" : "pending"}
        />
      </div>
    </>
  )
}
