import { NextResponse } from "next/server"

import { readSheet } from "@/lib/today/deck"
import { todayUser } from "@/lib/today/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** 오늘 시트 — 두 덱과 완료 여부. 꺼져 있거나 받는 사람이 아니면 404 (계약: omnis-reports/today-sheet/api.md) */
export async function GET() {
  const me = await todayUser()
  if (me instanceof NextResponse) return me
  return NextResponse.json(await readSheet(me.id))
}
