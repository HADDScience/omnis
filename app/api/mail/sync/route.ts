import { after, NextResponse } from "next/server"
import { apiError } from "@/lib/api"
import { mailUser } from "@/lib/mail/guard"
import { syncMail } from "@/lib/mail/service"
import { classifyError } from "@/lib/mail/transport"
import { collectMailAfterSync, mailCollectBefore } from "@/lib/objects/collect/mail"

export const runtime = "nodejs"
export const maxDuration = 60

/**
 * 받은함 · 보낸함에서 새 메일을 가져오고 받은함의 읽음을 웍스와 맞춘다(원문은 웍스 읽음을 바꾸지 않고 받는다). 한 번에 다 받지 않는다 —
 * { added, remaining, flagged } 를 돌려주고, 화면은 remaining 이 0 이 될 때까지 다시 부른다.
 */
export async function POST() {
  const me = await mailUser()
  if (!me) return apiError(404, "찾을 수 없습니다")
  try {
    // 글마다 처리의 메일 원천(dry, 대상자만) — 가져오기 전 상태를 잡아 두고, 새로 저장한 메일을 응답 뒤에 본다
    const before = await mailCollectBefore(me.id)
    const out = await syncMail(me.id)
    if (before && out.added > 0) after(() => collectMailAfterSync(me.id, before))
    return NextResponse.json(out)
  } catch (e) {
    const r = classifyError(e)
    const message =
      r.reason === "auth"
        ? "웍스 앱 비밀번호가 바뀌었거나 지워졌습니다. 연결을 끊고 다시 연결해 주세요"
        : r.reason === "imap-off"
          ? "웍스 메일의 IMAP/SMTP 사용이 꺼져 있습니다"
          : "웍스 메일 서버에 연결하지 못했습니다"
    return apiError(502, message, r.detail)
  }
}
