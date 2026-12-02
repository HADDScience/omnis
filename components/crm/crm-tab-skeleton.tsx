"use client"

import { ListHeadSkeleton, CardListSkeleton, TableSkeleton } from "@/components/ui/page-skeleton"
import { Header } from "@/components/layout/header"
import { CrmNav } from "./crm-nav"
import { NewRecordButton } from "./new-record-button"
import { cn } from "@/lib/utils"

export type CrmTab = "inquiries" | "quotes" | "samples" | "inventory" | "invoices" | "orgs"

export function tabOf(href: string): CrmTab {
  const seg = href.split("?")[0].split("/")[2] ?? ""
  return (["inquiries", "quotes", "samples", "inventory", "invoices", "orgs"] as const).find((t) => t === seg) ?? "quotes"
}

const CRUMB: Record<CrmTab, string> = {
  inquiries: "문의",
  quotes: "견적",
  samples: "샘플요청",
  inventory: "재고·생산",
  invoices: "세금계산서",
  orgs: "기관",
}

/**
 * 탭마다 실제 화면과 같은 폭 · 줄 수의 스켈레톤. 탭 줄은 진짜(CrmNav)라 누른 탭이 바로 켜져 있다.
 * 탭 전환(crm-tabs.tsx)과 각 탭의 loading.tsx 가 같은 것을 쓴다 — 둘이 이어져도 화면이 튀지 않게.
 */
export function CrmTabSkeleton({ tab }: { tab: CrmTab }) {
  const wide = tab === "quotes" || tab === "orgs" || tab === "invoices"
  return (
    <div data-crm-tab-skeleton={tab} aria-busy="true" className="contents">
      {/* 머리줄은 진짜를 바로(각 탭 page.tsx 와 같은 조각 · 단추) — 목록만 스켈레톤 */}
      <Header crumbs={["CRM", CRUMB[tab]]} actions={tab === "inquiries" ? undefined : <NewRecordButton />} />
      <div
        className={cn(
          "mx-auto w-full py-6",
          wide ? "max-w-[1100px]" : "max-w-[1000px]",
          tab === "invoices" ? "px-4 sm:px-6" : "px-6",
          tab === "inventory" && "pb-20"
        )}
      >
        <CrmNav />
        <ListHeadSkeleton />
        {tab === "quotes" && <TableSkeleton rows={9} cols={7} />}
        {tab === "inquiries" && <CardListSkeleton count={5} lines={2} />}
        {tab === "samples" && <CardListSkeleton count={6} lines={2} />}
        {tab === "invoices" && <CardListSkeleton count={6} lines={2} />}
        {tab === "orgs" && <CardListSkeleton count={7} lines={1} />}
        {tab === "inventory" && (
          <>
            <CardListSkeleton count={2} lines={3} />
            <div className="mt-8">
              <ListHeadSkeleton />
              <CardListSkeleton count={4} lines={1} />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
