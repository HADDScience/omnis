import { NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { syncMail } from "@/lib/mail/service"

export const runtime = "nodejs"
export const maxDuration = 60

/** 받은함 · 보낸함에서 새 메일을 가져온다(읽음 표시는 그대로) */
export async function POST() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  try {
    return NextResponse.json(await syncMail(me.id))
  } catch (e) {
    return apiError(502, "메일을 가져오지 못했습니다", e instanceof Error ? e.message : String(e))
  }
}
