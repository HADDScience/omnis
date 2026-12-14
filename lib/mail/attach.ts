// 메일 첨부 — 순수 규칙. 화면은 고르는 즉시 옴니스 첨부 경로로 올리고(4MB 이하 /api/files, 넘으면 큰 첨부 경로 · scope=private),
// 보내기(/api/mail/send)에는 파일 id 만 보낸다. 운영 Vercel 은 요청 본문이 4.5MB 를 넘으면 함수에 닿기 전에 막기 때문이다(2026-12-14).
// 서버가 id 를 다시 확인한다 — 「내가 올린, 아직 아무 데도 안 붙은 비공개 파일」 만 받는다(lib/file-access.ts 와 같은 판정).

/** 웍스 SMTP 한도 안 — 보낼 첨부의 합계 상한(전달은 원 메일 첨부까지 더한다) */
export const MAIL_ATTACH_LIMIT = 25 * 1024 * 1024
/** 한 통에 붙이는 파일 수 상한 — 요청 하나에 실을 id 수를 묶어 둔다 */
export const MAIL_ATTACH_MAX_FILES = 20

export const MAIL_ATTACH_LIMIT_ERROR = "첨부는 합계 25MB 까지입니다"

const MB = 1024 * 1024
export const mbLabel = (bytes: number) => `${(bytes / MB).toFixed(1)}MB`

/**
 * 고르는 순간 — 이미 붙인 것(합계 · 개수)에 더해 받을 수 있는 파일만 앞에서부터 받는다.
 * 넘친 것은 rejected 로 돌려 화면이 바로 알린다.
 */
export function pickWithinLimit<T extends { size: number }>(
  current: { total: number; count: number },
  picked: T[],
  limit = MAIL_ATTACH_LIMIT,
  maxFiles = MAIL_ATTACH_MAX_FILES,
): { accepted: T[]; rejected: T[]; reason: "size" | "count" | null } {
  const accepted: T[] = []
  const rejected: T[] = []
  let reason: "size" | "count" | null = null
  let total = current.total
  let count = current.count
  for (const f of picked) {
    if (count >= maxFiles) {
      rejected.push(f)
      reason ??= "count"
      continue
    }
    if (total + f.size > limit) {
      rejected.push(f)
      reason ??= "size"
      continue
    }
    accepted.push(f)
    total += f.size
    count += 1
  }
  return { accepted, rejected, reason }
}

export type MailFileRow = { id: string; name: string; size: number; mimeType: string; privateToUserId: string | null; messageId: string | null; taskId: string | null }

export type MailFileCheck = { ok: true; rows: MailFileRow[] } | { ok: false; status: number; error: string }

/** 보내기 요청의 파일 id 가 문자열 · 중복 없음 · 상한 안인가. 아니면 null */
export function parseFileIds(raw: unknown[]): string[] | null {
  const ids: string[] = []
  for (const v of raw) {
    if (typeof v !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(v)) return null
    if (!ids.includes(v)) ids.push(v)
  }
  return ids.length > MAIL_ATTACH_MAX_FILES ? null : ids
}

/**
 * 메일에 붙일 수 있는가 — 고른 id 가 모두 「내가 올린, 아직 글 · 업무에 안 붙은 비공개 파일」 이고 합계가 상한 안.
 * 없는 파일 · 남의 파일 · 공개 파일 · 이미 붙은 파일은 같은 404(남의 파일이 있다는 것도 새지 않게). 순서는 고른 순서대로.
 */
export function checkMailFiles(ids: string[], rows: MailFileRow[], userId: string, limit = MAIL_ATTACH_LIMIT): MailFileCheck {
  const out: MailFileRow[] = []
  let total = 0
  for (const id of ids) {
    const row = rows.find((r) => r.id === id)
    if (!row || row.privateToUserId !== userId || row.messageId || row.taskId)
      return { ok: false, status: 404, error: "첨부 파일을 찾을 수 없습니다 — 다시 올려 주세요" }
    total += row.size
    if (total > limit) return { ok: false, status: 400, error: MAIL_ATTACH_LIMIT_ERROR }
    out.push(row)
  }
  return { ok: true, rows: out }
}
