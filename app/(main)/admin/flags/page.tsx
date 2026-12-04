import type { Metadata } from "next"

import { FlagsSection } from "@/components/admin/flags-section"
import { prisma } from "@/lib/db"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { requireAdminPage } from "@/lib/admin-access-server"
import { loadFlags } from "@/lib/flags"

export const metadata: Metadata = { title: "스위치" }
export const dynamic = "force-dynamic"

/** 기능 스위치 · 사람 대상 — 저장하면 재배포 없이 30초 안에 모든 서버가 따른다(lib/flags.ts) */
export default async function AdminFlagsPage() {
  await requireAdminPage()
  const [state, members] = await Promise.all([
    loadFlags(),
    prisma.user.findMany({ where: { id: { not: SYSTEM_USER_ID }, ...ACTIVE_MEMBER_WHERE }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ])
  // 대상에 들어 있지만 지금 구성원이 아닌 사람도 이름으로 보이게
  const known = new Set(members.map((m) => m.id))
  const extraIds = [...new Set(state.people.flatMap((p) => [...p.ids, ...p.envIds]))].filter((id) => !known.has(id))
  const extra = extraIds.length ? await prisma.user.findMany({ where: { id: { in: extraIds } }, select: { id: true, name: true } }) : []
  return (
    <>
      <h1 className="sr-only">스위치</h1>
      <FlagsSection initial={state} members={[...members, ...extra]} />
    </>
  )
}
