// 작성 패널의 받는 사람 추천 — 최근 주고받은 상대(최근 순)와 옴니스 구성원. 순수 함수. 시험: lib/mail/contacts.test.ts
import type { Addr } from "./compose"

export interface Contact {
  name: string | null
  address: string
  /** 최근 주고받은 상대인가 · 구성원인가 */
  from: "recent" | "member"
  /** 옴니스 구성원 주소인가 — 칩 · 추천에 구성원 얼굴을 쓴다 */
  member?: boolean
}

/** 최근 메일 한 통의 사람들 — 보낸 사람 · 받는 사람 · 참조 */
export interface RecentMail {
  fromAddress: string
  fromName: string | null
  to: Addr[]
  cc: Addr[]
}

export const CONTACT_LIMIT = 20

const low = (a: string) => a.trim().toLowerCase()
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** mails 는 최근 순. 나와 빈 주소 · 주소 꼴이 아닌 것은 뺀다. 이름은 처음 본(가장 최근) 이름, 없으면 뒤에서 채운다 */
export function suggestContacts(mails: RecentMail[], members: { name: string; email: string | null }[], me: string, limit = CONTACT_LIMIT): Contact[] {
  const out = new Map<string, Contact>()
  const add = (name: string | null | undefined, address: string, from: Contact["from"]) => {
    const k = low(address)
    if (!EMAIL.test(k) || k === low(me)) return
    const seen = out.get(k)
    if (seen) {
      if (!seen.name && name) seen.name = name
      return
    }
    out.set(k, { name: name?.trim() || null, address: address.trim(), from })
  }
  for (const m of mails) {
    add(m.fromName, m.fromAddress, "recent")
    for (const a of [...m.to, ...m.cc]) add(a.name, a.address, "recent")
  }
  for (const u of members) if (u.email) add(u.name, u.email, "member")
  const memberSet = new Set(members.flatMap((u) => (u.email ? [low(u.email)] : [])))
  for (const c of out.values()) if (memberSet.has(low(c.address))) c.member = true
  return [...out.values()].slice(0, limit)
}

/** 받는 사람 칸에 이미 든 주소는 추천에서 뺀다 */
export function withoutChosen(list: Contact[], chosen: string): Contact[] {
  const picked = new Set(chosen.split(/[,;\n]/).map((s) => low(/<([^>]+)>/.exec(s)?.[1] ?? s)).filter(Boolean))
  return list.filter((c) => !picked.has(low(c.address)))
}
