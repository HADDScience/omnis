// 앱 AI 의 메일 도구(search_mail · read_mail_thread · draft_mail) — 서버 전용. 읽기 도구처럼 바로 돌고, 카드 두 가지를 남긴다.
//   메일 연결 카드 — 연결이 안 돼 있으면 「연결하기」 (한 실행에 한 장). 누르면 메일 탭 연결 단계 → 끝나면 이 대화로 돌아와 이어 간다
//   메일 초안 카드 — draft_mail 의 받는 사람 · 참조 · 제목 · 본문 · 첨부. 보내기는 사람이 카드의 「보내기」 를 눌러야(app/api/agent/mail-draft)
// 카드는 확인 카드(AgentStep)와 같은 줄에 EXECUTED 로 남긴다 — 승인 흐름을 타지 않으니 자동 승인 모드에서도 혼자 나가지 않는다.
// 메일은 나 혼자 있는 옴니스 방에서만 — 공유 세션의 카드 · 답은 다른 사람도 본다.
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import type { Caller } from "@/lib/omnis-mcp"
import type { MailDraft } from "@/lib/mail/draft"
import { draftText } from "@/lib/mail/draft"
import { mailDraftFor, mailToolGate, runMailRead } from "@/lib/tools/plan-mail"
import type { MailReadName } from "@/lib/tools/defs-mail"
import type { WritePreview } from "./tools"

export const MAIL_CONNECT_CARD = "mail_connect"
export const MAIL_DRAFT_CARD = "draft_mail"
/** 초안 카드를 보냈다 — AgentStep.result */
export const MAIL_SENT = "sent"

/** 나 혼자 있는 내 옴니스 방인가 */
export async function privateOmnisRoom(roomId: string, userId: string): Promise<boolean> {
  const r = await prisma.chatRoom.findUnique({ where: { id: roomId }, select: { kind: true, createdById: true, originRoomId: true, _count: { select: { members: true } } } })
  return !!r && r.kind === "OMNIS_DM" && r.createdById === userId && !r.originRoomId && r._count.members === 1
}

async function card(runId: string, toolCallId: string, toolName: string, preview: WritePreview) {
  await prisma.agentStep.create({
    data: { runId, toolCallId, approvalId: toolCallId, toolName, input: {}, preview: preview as object, planHash: "-", status: "EXECUTED", executedAt: new Date() },
  })
}

export async function runAgentMailTool(run: { id: string; roomId: string }, name: MailReadName, input: Record<string, unknown>, caller: Caller): Promise<string> {
  if (!(await privateOmnisRoom(run.roomId, caller.userId))) return "오류: 메일은 나 혼자 쓰는 옴니스 대화에서만 다룹니다. 공유한 대화에서는 열지 않습니다."
  const gate = await mailToolGate(caller)
  if (!gate.ok) {
    if (!gate.notConnected) return `오류: ${gate.error}`
    // 한 실행에 한 장 — 같은 id 라 두 번째는 이미 있다
    await card(run.id, `mail-connect-${run.id}`, MAIL_CONNECT_CARD, { title: "메일 연결", target: "", changes: [], risk: "", mailConnect: true }).catch((e: { code?: string }) => {
      if (e?.code !== "P2002") throw e
    })
    return "웍스 메일이 연결되어 있지 않습니다. 대화에 「연결하기」 카드를 띄웠습니다 — 사용자가 연결을 마치면 이 대화로 돌아와 이어서 요청합니다. 지금은 메일을 다루지 말고 짧게 연결을 부탁하세요."
  }
  if (name === "draft_mail") {
    const d = await mailDraftFor(caller, input)
    if (!d.ok) return `오류: ${d.error}`
    await card(run.id, `mail-draft-${randomUUID()}`, MAIL_DRAFT_CARD, draftPreview(d.draft))
    return `${draftText(d.draft)}\n\n초안 카드를 대화에 띄웠습니다. 보내기는 사용자가 카드의 「보내기」 를 눌러야 합니다 — 보냈다고 말하지 마세요.`
  }
  const r = await runMailRead(name, input, caller)
  return "error" in r ? `오류: ${r.error}` : r.text
}

export function draftPreview(d: MailDraft): WritePreview {
  return { title: "메일 초안", target: d.subject, changes: [], risk: "", mailDraft: d }
}
