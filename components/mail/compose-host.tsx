"use client"

// 메일 작성 패널의 자리 — 앱 셸에 하나. 탭을 옮겨도 패널 · 초안이 남는다. 메일 탭을 쓰는 사람에게만 뜬다
import { useEffect } from "react"
import dynamic from "next/dynamic"
import { AnimatePresence } from "motion/react"
import { useCurrentUser } from "@/components/layout/current-user"
import { bindComposeUser, useComposeState } from "./compose-store"

const ComposePanel = dynamic(() => import("./compose-panel").then((m) => m.ComposePanel), { ssr: false })

export function MailComposeHost() {
  const { userId, mail } = useCurrentUser()
  useEffect(() => bindComposeUser(mail ? userId : null), [userId, mail])
  const s = useComposeState()
  return <AnimatePresence>{mail && s.draft && <ComposePanel key={s.seq} draft={s.draft} />}</AnimatePresence>
}
