import { redirect } from "next/navigation"

interface Props {
  searchParams: Promise<{ tab?: string }>
}

/**
 * 옛 주소 — AI 제안은 옴니스 코어 통합 목록(/proposals, P7)으로 옮겼다.
 * 연혁 탭(?tab=records)은 연혁 제안으로, 그 밖은 지식 카드 제안으로 보낸다(옛 기본 탭이 지식 카드였다).
 */
export default async function OldProposalsPage({ searchParams }: Props) {
  const { tab } = await searchParams
  redirect(tab === "records" ? "/proposals?type=record" : "/proposals?type=card")
}
