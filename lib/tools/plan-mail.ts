// 메일 도구 실행 — 정의는 lib/tools/defs-mail.ts. 권한은 메일 탭과 같다(lib/mail/access-server.ts mailAllowed — 직원 · mail.users).
// 자기 메일만 — 모든 함수가 caller.userId 로만 찾는다. 보내는 길은 없다.
import type { Caller } from "@/lib/omnis-mcp"
import { mailAllowed } from "@/lib/mail/access-server"
import { buildMailDraft, draftText, type MailDraft } from "@/lib/mail/draft"
import { getThread, listThreads, mailStatus, syncMail } from "@/lib/mail/service"
import { MAIL_NOT_CONNECTED, type MailReadName } from "./defs-mail"

const kst = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t)
const addr = (a: { name?: string | null; address: string }) => (a.name ? `${a.name} <${a.address}>` : a.address)

/** 메일 도구를 쓸 수 있나 — 안 되면 까닭. 연결 안 됨은 MAIL_NOT_CONNECTED 로 시작한다(앱 AI 가 연결 카드를 띄운다) */
export async function mailToolGate(caller: Caller): Promise<{ ok: true; address: string } | { ok: false; error: string; notConnected?: true }> {
  if (caller.intern || caller.scope === "workbench" || !(await mailAllowed(caller.userId))) return { ok: false, error: "메일 도구를 쓸 수 없는 계정입니다." }
  const st = await mailStatus(caller.userId, null)
  if (!st.connected) return { ok: false, notConnected: true, error: `${MAIL_NOT_CONNECTED}. 옴니스 메일 탭에서 웍스 메일을 연결하면 쓸 수 있습니다.` }
  return { ok: true, address: st.address }
}

/** 초안 — 앱 AI 는 이 값으로 카드를 만든다 */
export async function mailDraftFor(caller: Caller, args: Record<string, unknown>): Promise<{ ok: true; draft: MailDraft } | { ok: false; error: string; notConnected?: true }> {
  const g = await mailToolGate(caller)
  if (!g.ok) return g
  return buildMailDraft(caller.userId, g.address, args)
}

export async function runMailRead(name: MailReadName, args: Record<string, unknown>, caller: Caller): Promise<{ text: string } | { error: string }> {
  const g = await mailToolGate(caller)
  if (!g.ok) return { error: g.error }
  switch (name) {
    case "search_mail": {
      // 새 메일을 잠깐 받아 온다(메일 탭의 가져오기와 같은 함수, 8초). 실패해도 받아 둔 목록으로 찾는다
      await syncMail(caller.userId, { budgetMs: 8_000 }).catch(() => null)
      const q = typeof args.query === "string" ? args.query.trim() : ""
      const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 30)
      const rows = (await listThreads(caller.userId, q || undefined)).slice(0, limit)
      if (!rows.length) return { text: q ? `「${q}」 로 찾은 메일이 없습니다.` : "받아 둔 메일이 없습니다." }
      return {
        text: rows
          .map((t) => `- thread=${t.id} · ${kst(t.lastAt)} · ${t.lastFromMe ? "내가 보냄" : "받음"} · ${t.people.join(", ") || "나"} · ${t.subject || "(제목 없음)"} · ${t.count}통${t.hasAttachment ? " · 첨부" : ""}\n  ${clip(t.preview.replace(/\s+/g, " "), 140)}`)
          .join("\n"),
      }
    }
    case "read_mail_thread": {
      const id = typeof args.thread_id === "string" ? args.thread_id.trim() : ""
      if (!id) return { error: "thread_id 를 주세요(search_mail 의 thread 값)." }
      const t = await getThread(caller.userId, id)
      if (!t) return { error: "그 메일 대화를 찾지 못했습니다." }
      let budget = 20_000
      const parts = [`제목: ${t.subject}`, `통 수: ${t.messages.length}`]
      for (const m of t.messages) {
        const body = clip((m.body || "").trim(), Math.max(Math.min(4_000, budget), 200))
        budget -= body.length
        parts.push(
          [
            "",
            `── 메일 id=${m.id} · ${kst(m.date)} · ${m.fromMe ? "내가 보냄" : "받음"}`,
            `보낸 사람: ${addr({ name: m.fromName, address: m.fromAddress })}`,
            `받는 사람: ${m.to.map(addr).join(", ") || "없음"}`,
            ...(m.cc.length ? [`참조: ${m.cc.map(addr).join(", ")}`] : []),
            ...(m.attachments.length ? [`첨부: ${m.attachments.map((a) => a.filename).join(", ")}`] : []),
            body || "(본문 없음)",
            ...(m.quoted ? ["(인용 원문은 뺐습니다)"] : []),
          ].join("\n")
        )
      }
      return { text: parts.join("\n") }
    }
    case "draft_mail": {
      const d = await buildMailDraft(caller.userId, g.address, args)
      if (!d.ok) return { error: d.error }
      return { text: `${draftText(d.draft)}\n\n보내기는 옴니스 메일 탭에서 사람이 합니다.` }
    }
  }
}
