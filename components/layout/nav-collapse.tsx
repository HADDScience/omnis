"use client"

import { createContext, useCallback, useContext, useState, type ReactNode } from "react"
import { apiUrl } from "@/lib/base-path"
import { NAV_COLLAPSED_KEY } from "@/lib/nav-collapse"

const Ctx = createContext<{ collapsed: boolean; toggle: () => void }>({ collapsed: false, toggle: () => {} })

/**
 * 셸의 바깥 칸. 접힘을 data-nav-collapsed 로 달아 globals.css 가 PC nav 폭(--nav-w)을 줄인다 — 제목줄도 같은 값으로 가운데를 비운다.
 * 첫 값은 서버가 읽어 준다(새로고침해도 깜빡이지 않게). 바꾸면 화면부터 바꾸고 서버에 남긴다
 */
export function NavCollapseRoot({ initial, className, children }: { initial: boolean; className?: string; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(initial)
  const toggle = useCallback(() => {
    setCollapsed((was) => {
      const next = !was
      void fetch(apiUrl("/api/workspace-layout"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patch: { [NAV_COLLAPSED_KEY]: next } }),
      }).catch(() => {
        // 저장이 안 돼도 이번 화면에서는 그대로 쓴다 — 다음 접속에 예전 값으로 열릴 뿐이다
      })
      return next
    })
  }, [])
  return (
    <Ctx.Provider value={{ collapsed, toggle }}>
      <div className={className} data-nav-collapsed={collapsed ? "" : undefined}>
        {children}
      </div>
    </Ctx.Provider>
  )
}

export function useNavCollapse() {
  return useContext(Ctx)
}
