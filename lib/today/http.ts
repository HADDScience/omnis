// 「오늘 할 일」 API 공통 — 세션(인턴 제외) · 스위치 · 받는 사람. 아니면 404(화면은 아무것도 그리지 않는다)
import { NextResponse } from "next/server"
import { auth } from "@/lib/auth"
import { receivesToday } from "./deck"

export type Me = { id: string; name: string }

export async function todayUser(): Promise<Me | NextResponse> {
  const session = await auth()
  if (!session?.user?.id)
    return NextResponse.json({ error: "인증 필요" }, { status: 401 })
  if (!(await receivesToday(session.user.id)))
    return NextResponse.json({ error: "없음" }, { status: 404 })
  return { id: session.user.id, name: session.user.name ?? "" }
}

export async function jsonBody(
  req: Request
): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json()
    return b && typeof b === "object" && !Array.isArray(b)
      ? (b as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export const bad = (error: string, status = 400) =>
  NextResponse.json({ error }, { status })
