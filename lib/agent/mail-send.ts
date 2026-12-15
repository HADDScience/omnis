// 메일 초안 카드의 「보내기」 — 사람이 눌렀을 때만 이 함수가 돈다(app/api/agent/steps/[stepId]/mail-send). 서버 전용.
// AI 도구 · MCP 에서는 부르지 않는다. 카드의 초안을 서버에서 다시 읽어 보내고(화면이 바꾼 값을 믿지 않는다),
// 카드를 연 사람 · 메일 탭 권한(직원 · mail.users) · 나 혼자 있는 옴니스 방 · 첨부 권한을 보낼 때 다시 본다. 보내기 번호는 카드 id — 한 번만 나간다.
import { prisma } from "@/lib/db"
import { mailUser } from "@/lib/mail/guard"
import { readMailFileRows } from "@/lib/mail/attach-server"
import { draftFiles, type MailDraft } from "@/lib/mail/draft"
import { sendMail } from "@/lib/mail/service"
import { MAIL_DRAFT_CARD, MAIL_SENT, privateOmnisRoom } from "./mail-tools"

export type MailSendOut = { ok: true } | { ok: false; status: number; error: string }

export async function sendDraftCard(stepId: string, defer?: (fn: () => Promise<void>) => void): Promise<MailSendOut> {
  const me = await mailUser()
  if (!me) return { ok: false, status: 404, error: "찾을 수 없습니다" }
  const step = await prisma.agentStep.findUnique({ where: { id: stepId }, include: { run: { select: { userId: true, roomId: true } } } })
  if (!step || step.toolName !== MAIL_DRAFT_CARD || step.run.userId !== me.id) return { ok: false, status: 404, error: "찾을 수 없습니다" }
  if (step.result === MAIL_SENT) return { ok: false, status: 409, error: "이미 보낸 메일입니다" }
  if (!(await privateOmnisRoom(step.run.roomId, me.id))) return { ok: false, status: 404, error: "찾을 수 없습니다" }
  const d = (step.preview as { mailDraft?: MailDraft } | null)?.mailDraft
  if (!d) return { ok: false, status: 404, error: "찾을 수 없습니다" }
  const rows = await draftFiles(me.id, d.files.map((f) => f.id))
  if (!rows.ok) return { ok: false, status: 400, error: rows.error }
  const loaded = await readMailFileRows(rows.rows)
  if (!loaded.ok) return loaded
  const files = loaded.files
  const r =
    d.kind === "reply"
      ? await sendMail(me.id, me.name, { kind: "reply", threadId: d.threadId ?? "", messageId: d.messageId, all: !!d.all, text: d.text, files }, step.id, defer)
      : await sendMail(me.id, me.name, { kind: "new", to: d.to, cc: d.cc, subject: d.subject, text: d.text, files }, step.id, defer)
  if (!r.ok) return { ok: false, status: 400, error: r.error }
  await prisma.agentStep.update({ where: { id: step.id }, data: { result: MAIL_SENT, decidedById: me.id, decidedAt: new Date() } })
  return { ok: true }
}
