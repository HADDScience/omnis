// 메일 탭을 쓰는 사람 — 순수 규칙. 서버에서 읽기는 lib/mail/access-server.ts. 시험: lib/mail/access.test.ts
// 대상(mail.users): Global Config → 환경변수 MAIL_ALLOW_USER_IDS → 아무도 없음. 직원만(인턴 · 만료 계정은 대상에 있어도 못 쓴다).

export interface MailPeople {
  ids: string[]
  all: boolean
}

/** 대상에 든 사람인가 — id 로 맞춘다. 시험 서버는 시드의 id 가 매번 달라 이름(「팀장」)으로도 맞춘다 */
export function inMailPeople(p: MailPeople, user: { id: string; name?: string | null }): boolean {
  if (p.all) return true
  if (p.ids.includes(user.id)) return true
  return !!user.name && p.ids.includes(user.name)
}

export function mailAllowedFor(p: MailPeople, user: { id: string; name?: string | null; staff: boolean }): boolean {
  return user.staff && inMailPeople(p, user)
}
