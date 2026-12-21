"use client"

import { useEffect } from "react"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"

/**
 * 곧바로 돌아갈 곳으로 — 돌아갈 곳(callbackUrl)은 basePath 를 포함한 주소라 서버 redirect 대신 통째로 옮긴다
 * (SSO 의 /sso/authorize 는 라우트 핸들러라 클라이언트 내비게이션으로는 302 를 못 따라간다).
 */
export function ReturnNow({ to }: { to: string | null }) {
  useEffect(() => {
    window.location.replace(to ?? apiUrl("/chat"))
  }, [to])
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background" aria-busy>
      <Spinner className="h-5 w-5 text-muted-foreground" />
    </main>
  )
}
