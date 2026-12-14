// 화면의 보내기 요청 — 시간 제한 · 실패 이유 · 다시 시도해도 한 번만 나가게 하는 보내기 번호. 브라우저 전용
import { apiUrl } from "@/lib/base-path"

/** 서버 라우트 상한(60초)보다 조금 길게 — 서버가 먼저 실패를 돌려줄 틈을 둔다 */
export const SEND_TIMEOUT_MS = 70_000

export type SendOutcome = { ok: true; threadId: string | null } | { ok: false; error: string }

/** 보내기 번호 — 같은 메일을 다시 시도하면 같은 번호를 보낸다. http(사내 dev)에서는 crypto.randomUUID 가 없어 직접 만든다 */
export function newSendId(): string {
  const rand = () => Math.random().toString(36).slice(2, 10)
  return `${Date.now().toString(36)}-${rand()}-${rand()}`
}

export async function postMail(form: FormData, sendId: string, ms = SEND_TIMEOUT_MS): Promise<SendOutcome> {
  form.set("sendId", sendId)
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  try {
    const res = await fetch(apiUrl("/api/mail/send"), { method: "POST", body: form, signal: ctl.signal })
    const body = (await res.json().catch(() => ({}))) as { error?: string; threadId?: string | null }
    if (!res.ok) return { ok: false, error: body.error ?? `보내지 못했습니다 (${res.status})` }
    return { ok: true, threadId: body.threadId ?? null }
  } catch {
    if (ctl.signal.aborted) return { ok: false, error: `${Math.round(ms / 1000)}초 동안 응답이 없어 멈췄습니다` }
    return { ok: false, error: navigator.onLine ? "서버 응답을 받지 못했습니다" : "오프라인이라 보내지 못했습니다" }
  } finally {
    clearTimeout(timer)
  }
}

/** 보낸 사본은 응답 뒤에 들어온다(보낸편지함 저장 · 가져오기) — 이 간격으로 몇 번 다시 읽는다 */
export const AFTER_SEND_RELOADS_MS = [1_500, 4_000, 8_000, 15_000] as const

/** fn 을 AFTER_SEND_RELOADS_MS 에 맞춰 부른다. 돌려준 함수로 남은 것을 취소한다 */
export function reloadsAfterSend(fn: () => void): () => void {
  const timers = AFTER_SEND_RELOADS_MS.map((ms) => setTimeout(fn, ms))
  return () => timers.forEach(clearTimeout)
}
