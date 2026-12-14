import type { Metadata } from "next"
import { WorksGuide } from "@/components/mail/works-guide"

// 로그인 없이 열리는 안내 — iOS 홈 화면 앱이 Safari 앱으로 연다(components/mail/works-guide.tsx)
export const metadata: Metadata = { title: "웍스 앱 비밀번호 안내", robots: { index: false, follow: false } }

export default function Page() {
  return <WorksGuide />
}
