// 메일 스레드 묶기 — 순수 함수(DB 없음). 시험: lib/mail/thread.test.ts
//
// 1. Message-ID · In-Reply-To · References 로 잇는다(받은함 · 보낸함을 가로질러).
// 2. 헤더로 이어지지 않은 메일은 제목을 정규화(Re:/RE:/FW:/Fwd:/답장:/전달: … 제거)하고, 같은 상대가 낀 스레드에 붙인다.
//    웍스 화면의 「주고받은 메일」 과 같은 묶음 — 제목만 같고 상대가 다르면 따로 둔다.
//    앞 스레드의 마지막 메일에서 30일이 넘게 지난 메일은 제목 · 상대가 같아도 새 스레드로 둔다(헤더로 이어진 것은 기간과 상관없이 잇는다).
//
// 웹메일 중에는 답장 제목의 머리 뒤 공백을 URL 인코딩한 「+」 로 남기는 곳이 있다(예: 'Re:RE:+제목').
// 그래서 머리를 뗄 때 바로 뒤의 + · 공백 · 전각 공백도 함께 뗀다. 제목 안의 +(예: C++)는 머리 바로 뒤가 아니면 그대로 둔다.

export interface ThreadInput {
  id: string
  messageId: string | null
  inReplyTo: string | null
  references: string[]
  subject: string
  fromAddress: string
  to: { address: string }[]
  cc: { address: string }[]
  date: Date
}

const PREFIX = /^[\s\u3000+]*((re|fw|fwd|aw|wg|sv|vs|답장|회신|전달|re\[\d+\])\s*[:：]|\[(re|fw|fwd)\])[\s\u3000+]*/i

/** 헤더 없이 제목 · 상대로 이을 수 있는 간격 — 앞 스레드의 마지막 메일부터 */
export const SUBJECT_JOIN_DAYS = 30
const JOIN_MS = SUBJECT_JOIN_DAYS * 24 * 60 * 60 * 1000

/** 제목에서 회신 · 전달 머리말을 모두 걷고 공백을 줄인다. 대소문자는 소문자로 */
export function normalizeSubject(subject: string): string {
  let s = subject ?? ""
  for (let i = 0; i < 10; i++) {
    const next = s.replace(PREFIX, "")
    if (next === s) break
    s = next
  }
  return s.replace(/\s+/g, " ").trim().toLowerCase()
}

const norm = (id: string | null | undefined) => (id ? id.trim().replace(/^<|>$/g, "").toLowerCase() : null)
const addr = (a: string) => a.trim().toLowerCase()

/** 나를 뺀 상대들 */
function partiesOf(m: ThreadInput, me: string): Set<string> {
  const all = [m.fromAddress, ...m.to.map((t) => t.address), ...m.cc.map((t) => t.address)].map(addr)
  return new Set(all.filter((a) => a && a !== me))
}

/**
 * 메일을 스레드로 묶는다. 돌려주는 값: 메일 id → 스레드 id(그 스레드에서 가장 이른 메일의 id).
 * me 는 내 주소 — 제목 보조 묶기에서 상대를 셀 때 뺀다.
 */
export function buildThreads(messages: ThreadInput[], me: string): Map<string, string> {
  const sorted = [...messages].sort((a, b) => a.date.getTime() - b.date.getTime() || a.id.localeCompare(b.id))
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    let c = x
    while (parent.get(c) !== r) {
      const n = parent.get(c)!
      parent.set(c, r)
      c = n
    }
    return r
  }
  const union = (a: string, b: string) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent.set(rb, ra)
  }
  for (const m of sorted) parent.set(m.id, m.id)

  // 1) 헤더로 잇기 — 같은 Message-ID(받은함과 보낸함 사본)도 하나로
  const byMsgId = new Map<string, string>()
  for (const m of sorted) {
    const k = norm(m.messageId)
    if (!k) continue
    const seen = byMsgId.get(k)
    if (seen) union(seen, m.id)
    else byMsgId.set(k, m.id)
  }
  for (const m of sorted) {
    const refs = [...m.references, m.inReplyTo].map(norm).filter((x): x is string => !!x)
    for (const r of refs) {
      const hit = byMsgId.get(r)
      if (hit) union(hit, m.id)
    }
  }

  // 2) 제목 + 상대로 보조 — 헤더로 이어진 묶음 단위로 본다. 묶음은 가장 이른 메일 순서로 돈다
  const me_ = addr(me)
  type Group = { subject: string; parties: Set<string>; first: number; last: number }
  const groups = new Map<string, Group>()
  for (const m of sorted) {
    const root = find(m.id)
    const t = m.date.getTime()
    const g = groups.get(root) ?? { subject: normalizeSubject(m.subject), parties: new Set<string>(), first: t, last: t }
    for (const p of partiesOf(m, me_)) g.parties.add(p)
    g.last = Math.max(g.last, t)
    groups.set(root, g)
  }
  const bySubject = new Map<string, string[]>()
  for (const [root, g] of groups) {
    if (!g.subject) continue
    const list = bySubject.get(g.subject) ?? []
    const mate = list.find((other) => {
      const og = groups.get(find(other))
      return og && g.first - og.last <= JOIN_MS && [...g.parties].some((p) => og.parties.has(p))
    })
    if (mate) {
      union(mate, root)
      const merged = groups.get(find(mate))!
      for (const p of g.parties) merged.parties.add(p)
      merged.last = Math.max(merged.last, g.last)
    } else {
      list.push(root)
      bySubject.set(g.subject, list)
    }
  }

  // 스레드 id = 가장 이른 메일의 id
  const earliest = new Map<string, string>()
  for (const m of sorted) {
    const r = find(m.id)
    if (!earliest.has(r)) earliest.set(r, m.id)
  }
  const out = new Map<string, string>()
  for (const m of sorted) out.set(m.id, earliest.get(find(m.id))!)
  return out
}
