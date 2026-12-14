"use client"

import { Fragment, type ReactNode } from "react"
import { NotificationBell } from "./notification-bell"
import { NAV_DESKTOP_QUERY } from "./floating-nav"
import { useHeaderSubnav } from "./header-subnav"
import { useMediaQuery } from "@/hooks/use-media-query"

interface HeaderProps {
  title?: string
  crumbs?: string[]
  actions?: ReactNode
  /** 제목 자리에 놓을 것(제목 대신) — 업무 탭의 「내 업무 ▾」 */
  lead?: ReactNode
  /** 알림 바로 옆 — PC 는 떠 있는 nav 오른쪽, 폰은 알림 종 왼쪽 */
  besideNav?: ReactNode
}

export function Header({ title, crumbs, actions, lead, besideNav }: HeaderProps) {
  // PC 에서는 알림 종·마이 원이 떠 있는 nav 옆에 있다. 폰의 마이 원은 하단 nav 오른쪽 끝이다
  const isMdUp = useMediaQuery(NAV_DESKTOP_QUERY)
  const subnav = useHeaderSubnav()
  return (
    <>
      <header
        // h-12 는 3rem = 39px(루트 81.25%)이라 44px 터치 타깃이 안 들어간다.
        // 터치 기기에서만 헤더를 키운다 — 마우스 환경 밀도는 그대로 둔다.
        // PC 에서는 떠 있는 nav 가 이 줄 가운데에 겹친다 — 가운데 칸(--nav-w)을 비우고 제목은 왼쪽, 버튼은 오른쪽 칸에 둔다
        className="flex h-12 shrink-0 items-center gap-3 border-b bg-background px-4 md:grid md:grid-cols-[minmax(0,1fr)_var(--nav-w)_minmax(0,1fr)] [@media(pointer:coarse)]:h-[52px]"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {lead ? (
            lead
          ) : crumbs && crumbs.length > 0 ? (
            crumbs.map((c, i) => {
              // 좁은 화면에서는 마지막 조각만 남긴다. 320px 에서 "CRM / 견적 /
              // HADD240924-001" 세 조각이 전부 잘려, 어느 하나도 읽히지 않았다.
              const isLast = i === crumbs.length - 1
              const hideOnNarrow = isLast ? "" : "hidden sm:inline"
              return (
                <Fragment key={i}>
                  {i > 0 && (
                    <span className={`hidden text-xs text-muted-foreground sm:inline`}>/</span>
                  )}
                  <span
                    className={
                      (isLast
                        ? "truncate text-[13px] font-semibold text-foreground"
                        : "truncate text-[13px] text-muted-foreground") +
                      (hideOnNarrow ? " " + hideOnNarrow : "")
                    }
                  >
                    {c}
                  </span>
                </Fragment>
              )
            })
          ) : title ? (
            <span className="truncate text-sm font-semibold">{title}</span>
          ) : null}
        </div>
        <div aria-hidden className="hidden md:block" />
        <div className="flex min-w-0 items-center gap-1 md:w-full md:justify-self-end">
          {besideNav && <div className="flex shrink-0 items-center max-md:order-1 md:pl-1.5">{besideNav}</div>}
          <div className="flex min-w-0 items-center gap-1 md:ml-auto">{actions}</div>
          {!isMdUp && (
            // 폰의 알림 종 — PC nav 의 알림 원과 같은 유리 원(.glass). 아이콘은 원 한가운데(버튼이 원을 채운다)
            <div className="glass ml-1 flex size-10 max-md:order-2 shrink-0 items-center justify-center rounded-full [@media(pointer:coarse)]:size-[44px] [&_button]:size-full! [&_button]:rounded-full">
              <NotificationBell />
            </div>
          )}
        </div>
      </header>
      {subnav}
    </>
  )
}
