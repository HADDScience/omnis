import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { apiError, parseJson } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { connectMail, disconnectMail } from "@/lib/mail/service"

export const runtime = "nodejs"

const Schema = z.object({ address: z.string().trim().email("메일 주소를 확인해 주세요"), password: z.string().trim().min(1, "비밀번호를 붙여 넣어 주세요").max(200) })

const REASON = { auth: "비밀번호가 맞지 않습니다", "imap-off": "웍스 메일의 IMAP/SMTP 사용이 꺼져 있습니다", network: "웍스 메일 서버에 연결하지 못했습니다" } as const

/** 외부 앱 비밀번호로 시험 접속 → 되면 암호화해 저장 */
export async function POST(req: NextRequest) {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  const parsed = Schema.safeParse(await parseJson(req))
  if (!parsed.success) return apiError(400, parsed.error.issues[0]?.message ?? "잘못된 요청입니다")
  const r = await connectMail(me.id, parsed.data.address, parsed.data.password)
  if (!r.ok) return NextResponse.json({ ok: false, reason: r.reason, error: REASON[r.reason] }, { status: 400 })
  // 연결한 주소는 메일 연결에 남고, 계정 이메일이 비었으면 거기에도(lib/mail/service.ts rememberAccountEmail)
  return NextResponse.json({ ok: true, address: parsed.data.address })
}

/** 연결 해제 — 비밀번호와 가져온 메일을 지운다. 주소는 남긴다 */
export async function DELETE() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  await disconnectMail(me.id)
  return NextResponse.json({ ok: true })
}
