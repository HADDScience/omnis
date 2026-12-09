// /회의록 명령 — 자유롭게 쓴 글을 회의록 칸(종류 · 일시 · 장소 · 참석자 · 안건 · 참고할 점)으로 나눈 초안.
// 서버(app/api/ai/structure-meeting)와 시트(components/chat/meeting-note-sheet.tsx)가 같이 쓴다. prisma 를 들이지 않는다(브라우저에서도 부른다).
//
// 두 가지 길로 초안을 만든다.
//   1) AI(Gemini) 응답 → groundMeetingDraft 로 다듬는다. 원문에 없는 값은 버린다 — 지어내지 않는다.
//   2) AI 를 못 쓸 때(키 없음 · 실패) → fallbackMeetingDraft. 「장소: …」 같은 머리말 · 시각 · 번호 목록만 읽는 규칙 나누기.
// 나누지 못한 칸은 비워 둔다. 시트는 빈 칸이 있는 단계를 펼친 채로 열어 사람이 채우게 한다.
import {
  MEETING_AGENDA_MAX,
  MEETING_EXTERNAL_MAX,
  MEETING_KINDS,
  MEETING_NOTES_PER_ITEM_MAX,
  MEETING_NOTE_LINE_MAX,
  MEETING_TITLE_MAX,
  type MeetingKind,
} from "@/lib/schemas/meeting-note"

/** 칸 길이 상한 — lib/schemas/meeting-note.ts 와 같다(초안이 저장 검사에 걸리지 않게 미리 자른다) */
const MEETING_LIMITS = {
  TITLE: MEETING_TITLE_MAX,
  AGENDA: MEETING_AGENDA_MAX,
  NOTE_LINE: MEETING_NOTE_LINE_MAX,
  NOTES_PER_ITEM: MEETING_NOTES_PER_ITEM_MAX,
  EXTERNAL: MEETING_EXTERNAL_MAX,
  NAME: 40,
  AFFILIATION: 60,
  PLACE: 100,
} as const

export const MEETING_COMMAND = "/회의록"

export interface MeetingDraftAgenda {
  title: string
  notes: string[]
  ownerUserId: string | null
}

export interface MeetingDraft {
  kind: MeetingKind | null
  title: string | null
  /** YYYY-MM-DD — 원문에 날짜가 없으면 null(시트가 오늘로 둔다) */
  date: string | null
  startTime: string | null
  endTime: string | null
  place: string | null
  orgText: string | null
  /** 사내 참석자 userId — 그 방에서 고를 수 있는 사람 중 원문에 이름이 나온 사람만 */
  inside: string[]
  outside: { name: string; affiliation: string | null }[]
  agenda: MeetingDraftAgenda[]
  takeaways: string | null
}

export const EMPTY_MEETING_DRAFT: MeetingDraft = {
  kind: null,
  title: null,
  date: null,
  startTime: null,
  endTime: null,
  place: null,
  orgText: null,
  inside: [],
  outside: [],
  agenda: [],
  takeaways: null,
}

type Person = { id: string; name: string }

/** "/회의록 …" 의 뒤 글. 명령이 아니면 null. 「/회의록정리」 처럼 붙여 쓴 것은 명령이 아니다 */
export function meetingCommandBody(text: string): string | null {
  const t = text.trim()
  if (!t.startsWith(MEETING_COMMAND)) return null
  const rest = t.slice(MEETING_COMMAND.length)
  if (rest && !/^\s/.test(rest)) return null
  return rest.trim()
}

// ─── 공통 손질 ───────────────────────────────────────────────

const squash = (s: string) => s.replace(/\s+/g, " ").trim()
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s)

/** 원문에 그대로 있나 — 띄어쓰기 · 대소문자는 가리지 않는다 */
function inText(value: string, text: string): boolean {
  const v = value.replace(/\s+/g, "").toLowerCase()
  return v.length > 0 && text.replace(/\s+/g, "").toLowerCase().includes(v)
}

/** 원문에 얼마나 기대나 — 두 글자 이상 낱말 중 원문에 있는 비율. AI 가 줄여 쓴 안건은 살리고, 없던 말은 버린다 */
function grounded(value: string, text: string, min = 0.6): boolean {
  const words = value.split(/[\s,.·:;()\[\]「」'"!?~/-]+/).filter((w) => w.length >= 2)
  if (words.length === 0) return inText(value, text)
  const hit = words.filter((w) => inText(w.replace(/(은|는|이|가|을|를|의|에|와|과|로|으로|에서|까지|부터)$/, ""), text) || inText(w, text)).length
  return hit / words.length >= min
}

/** 원문에 그 사람이 나오나 — 이름 전체, 또는 세 글자 이상 이름의 끝 두 글자(「우창」) */
function mentioned(p: Person, text: string): boolean {
  if (inText(p.name, text)) return true
  return p.name.length >= 3 && inText(p.name.slice(-2), text)
}

function findPerson(hint: string, people: Person[]): Person | null {
  const h = hint.replace(/(님|씨|선생님|대표님|과장님|팀장님)$/, "").trim()
  if (!h) return null
  return (
    people.find((p) => p.name === h) ??
    people.find((p) => p.name.includes(h) && h.length >= 2) ??
    people.find((p) => p.name.length >= 3 && h === p.name.slice(-2)) ??
    null
  )
}

const pad = (n: number) => String(n).padStart(2, "0")
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`

function addDays(today: string, n: number): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return ymd(d)
}

function validYmd(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && ymd(d) === s
}

/** 원문에서 날짜 하나 — 2026-12-09 · 2026.12.9 · 12/9 · 12월 9일 · 오늘 · 어제 · 그제 */
export function findDate(text: string, today: string): string | null {
  const full = text.match(/(20\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/)
  if (full) {
    const s = `${full[1]}-${pad(+full[2])}-${pad(+full[3])}`
    if (validYmd(s)) return s
  }
  const md = text.match(/(?<![\d:])(\d{1,2})\s*(?:\/|월\s*)(\d{1,2})(?:\s*일)?(?![\d:])/)
  if (md) {
    const s = `${today.slice(0, 4)}-${pad(+md[1])}-${pad(+md[2])}`
    if (validYmd(s)) return s
  }
  if (/그제|그저께/.test(text)) return addDays(today, -2)
  if (/어제/.test(text)) return addDays(today, -1)
  if (/오늘/.test(text)) return today
  return null
}

/** 원문에서 시각 — 10:00~11:30 · 10시~11시 반 · 오후 2시 */
export function findTimes(text: string): { start: string | null; end: string | null } {
  const one = String.raw`(오전|오후)?\s*(\d{1,2})\s*(?::\s*(\d{2})|시\s*(?:(\d{1,2})\s*분|(반))?)`
  const re = new RegExp(`${one}(?:\\s*[~\\-–]\\s*${one})?`)
  const m = text.match(re)
  if (!m || (!m[3] && !/시/.test(m[0]))) return { start: null, end: null }
  const at = (ampm: string | undefined, h: string, mm: string | undefined, min: string | undefined, half: string | undefined, carry?: string) => {
    let hour = +h
    const pm = ampm ?? carry
    if (pm === "오후" && hour < 12) hour += 12
    if (pm === "오전" && hour === 12) hour = 0
    const minute = mm ? +mm : min ? +min : half ? 30 : 0
    if (hour > 23 || minute > 59) return null
    return `${pad(hour)}:${pad(minute)}`
  }
  const start = at(m[1], m[2], m[3], m[4], m[5])
  const end = m[7] ? at(m[6], m[7], m[8], m[9], m[10], m[6] ?? m[1]) : null
  return { start, end: start && end && end > start ? end : null }
}

/** 시각이 원문에 나오나 — 「14:00」 이 「오후 2시」 로 쓰였어도 인정한다 */
function timeInText(hhmm: string, text: string): boolean {
  const { start, end } = findTimes(text)
  if (hhmm === start || hhmm === end) return true
  const h = +hhmm.slice(0, 2)
  return new RegExp(`(?<!\\d)(${h}|${h > 12 ? h - 12 : h}|${pad(h)})\\s*(:|시)`).test(text)
}

function guessKind(text: string): MeetingKind | null {
  if (/세미나|교육|행사|설명회|박람회|포럼|컨퍼런스|웨비나/.test(text)) return "event"
  if (/상담|방문|내방|컨설팅/.test(text)) return "consult"
  // 「업체」 「고객사」 는 안건에도 흔히 나온다(「인쇄 업체 비교」) — 자리를 가리키는 말만 본다
  if (/외부\s*(?:미팅|회의)/.test(text)) return "external_meeting"
  if (/회의/.test(text)) return "internal"
  if (/미팅/.test(text)) return "external_meeting"
  return null
}

// ─── 1) 규칙 나누기 ─────────────────────────────────────────

const LABEL = /^\s*(제목|일시|날짜|시간|장소|기관|상대\s*기관|상대|참석자?|외부\s*참석자?|안건|참고할?\s*점|참고|메모)\s*[:：]\s*(.*)$/
const BULLET = /^\s*(?:[-*•·]|\d+[.)])\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/

/** AI 없이 — 머리말(「장소: …」) · 시각 · 날짜 · 번호 목록만 읽는다. 모르는 칸은 비운다 */
export function fallbackMeetingDraft(body: string, people: Person[], today: string): MeetingDraft {
  const d: MeetingDraft = { ...EMPTY_MEETING_DRAFT, inside: [], outside: [], agenda: [] }
  const lines = body.split("\n")
  const loose: string[] = []
  let current: MeetingDraftAgenda | null = null
  let inTakeaways = false
  const takeaways: string[] = []

  const addPeople = (list: string, external: boolean) => {
    for (const raw of list.split(/[,、·/]|\s{2,}/)) {
      const piece = raw.trim()
      if (!piece) continue
      const aff = piece.match(/^(.+?)\s*[(（](.+?)[)）]$/)
      const name = squash(aff ? aff[1] : piece)
      const p = external ? null : findPerson(name, people)
      if (p) {
        if (!d.inside.includes(p.id)) d.inside.push(p.id)
      } else if (name) {
        d.outside.push({ name: clip(name, MEETING_LIMITS.NAME), affiliation: aff ? clip(squash(aff[2]), MEETING_LIMITS.AFFILIATION) : null })
      }
    }
  }

  for (const line of lines) {
    if (!line.trim()) continue
    const label = line.match(LABEL)
    if (label) {
      const key = label[1].replace(/\s+/g, "")
      const value = squash(label[2])
      inTakeaways = false
      if (key === "제목" && value) d.title = clip(value, MEETING_LIMITS.TITLE)
      else if ((key === "일시" || key === "날짜" || key === "시간") && value) {
        d.date ??= findDate(value, today)
        const t = findTimes(value)
        d.startTime ??= t.start
        d.endTime ??= t.end
      } else if (key === "장소" && value) d.place = clip(value, MEETING_LIMITS.PLACE)
      else if ((key === "기관" || key === "상대기관" || key === "상대") && value) d.orgText = clip(value, MEETING_LIMITS.PLACE)
      else if ((key === "참석" || key === "참석자") && value) addPeople(value, false)
      else if ((key === "외부참석" || key === "외부참석자") && value) addPeople(value, true)
      else if (key === "참고할점" || key === "참고" || key === "참고점") {
        inTakeaways = true
        if (value) takeaways.push(value)
      } else if (key === "안건" && value) {
        current = { title: clip(value, MEETING_LIMITS.TITLE), notes: [], ownerUserId: null }
        d.agenda.push(current)
      }
      continue
    }
    if (inTakeaways) {
      takeaways.push(squash(line.replace(BULLET, "$1")))
      continue
    }
    const numbered = line.match(NUMBERED)
    const bullet = line.match(BULLET)
    if (numbered) {
      current = { title: clip(squash(numbered[1]), MEETING_LIMITS.TITLE), notes: [], ownerUserId: null }
      d.agenda.push(current)
    } else if (bullet) {
      const text = squash(bullet[1])
      // 들여 쓴 글머리표는 바로 위 번호 안건의 메모, 아니면 안건 하나
      if (current && /^\s+/.test(line) && current.notes.length < MEETING_LIMITS.NOTES_PER_ITEM) current.notes.push(clip(text, MEETING_LIMITS.NOTE_LINE))
      else {
        current = { title: clip(text, MEETING_LIMITS.TITLE), notes: [], ownerUserId: null }
        d.agenda.push(current)
      }
    } else {
      loose.push(squash(line))
    }
  }

  // 머리말 없이 쓴 첫 줄이 제목이다. 날짜 · 시각만 있는 줄은 제목이 아니다
  if (!d.title) {
    const first = loose.find((l) => l.replace(/[\d\s:~.\-/년월일시분반오전후(),]/g, "").length > 0)
    if (first) d.title = clip(first, MEETING_LIMITS.TITLE)
  }
  d.date ??= findDate(body, today)
  if (!d.startTime) {
    const t = findTimes(body)
    d.startTime = t.start
    d.endTime = t.end
  }
  // 머리말 없이 이름이 나온 사람 — 사내 사람만(밖의 이름은 무엇이 이름인지 규칙으로 알 수 없다)
  for (const p of people) if (!d.inside.includes(p.id) && mentioned(p, body) && /참석|같이|함께|와\s|과\s/.test(body)) d.inside.push(p.id)
  d.kind = guessKind(body)
  d.takeaways = takeaways.length ? clip(takeaways.join("\n"), 2000) : null
  d.agenda = d.agenda.slice(0, MEETING_LIMITS.AGENDA)
  d.outside = d.outside.slice(0, MEETING_LIMITS.EXTERNAL)
  return d
}

// ─── 2) AI 응답 다듬기 ──────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" ? squash(v) : "")

/**
 * AI 응답(모양을 믿지 않는다) → 초안. 원문(body)에 기대지 않는 값은 버린다.
 * - 장소 · 기관 · 외부 참석자 이름 · 소속: 원문에 그대로 있어야 한다
 * - 사내 참석자 · 안건 담당: 고를 수 있는 사람(people) 중 원문에 이름이 나온 사람만
 * - 날짜 · 시각: 원문에 날짜 · 그 시각이 있어야 한다
 * - 제목 · 안건 · 메모 · 참고할 점: 낱말의 60% 이상이 원문에 있어야 한다(줄여 쓴 것은 살린다)
 */
export function groundMeetingDraft(raw: unknown, body: string, people: Person[], today: string): MeetingDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const d: MeetingDraft = { ...EMPTY_MEETING_DRAFT, inside: [], outside: [], agenda: [] }

  const kind = str(r.kind)
  d.kind = (MEETING_KINDS as readonly string[]).includes(kind) ? (kind as MeetingKind) : null

  const title = str(r.title)
  if (title && grounded(title, body, 0.5)) d.title = clip(title, MEETING_LIMITS.TITLE)

  const date = str(r.date)
  if (validYmd(date) && findDate(body, today) !== null) d.date = date

  for (const key of ["startTime", "endTime"] as const) {
    const t = str(r[key])
    if (/^\d{2}:\d{2}$/.test(t) && timeInText(t, body)) d[key] = t
  }
  if (d.startTime && d.endTime && d.endTime <= d.startTime) d.endTime = null
  if (!d.startTime) d.endTime = null

  const place = str(r.place)
  if (place && inText(place, body)) d.place = clip(place, MEETING_LIMITS.PLACE)
  const org = str(r.orgText)
  if (org && inText(org, body)) d.orgText = clip(org, MEETING_LIMITS.PLACE)

  const names = Array.isArray(r.attendees) ? r.attendees : []
  for (const a of names) {
    const o = (a && typeof a === "object" ? a : { name: a }) as Record<string, unknown>
    const name = str(o.name)
    if (!name || !inText(name, body)) continue
    const p = findPerson(name, people)
    if (p && mentioned(p, body)) {
      if (!d.inside.includes(p.id)) d.inside.push(p.id)
      continue
    }
    if (d.outside.some((x) => x.name === name)) continue
    const aff = str(o.affiliation)
    d.outside.push({ name: clip(name, MEETING_LIMITS.NAME), affiliation: aff && inText(aff, body) ? clip(aff, MEETING_LIMITS.AFFILIATION) : null })
  }

  const items = Array.isArray(r.agenda) ? r.agenda : []
  for (const it of items) {
    const o = (it && typeof it === "object" ? it : { title: it }) as Record<string, unknown>
    const t = str(o.title)
    if (!t || !grounded(t, body)) continue
    const notes = (Array.isArray(o.notes) ? o.notes : []).map(str).filter((n) => n && grounded(n, body))
    const owner = str(o.owner)
    const p = owner ? findPerson(owner, people) : null
    d.agenda.push({
      title: clip(t, MEETING_LIMITS.TITLE),
      notes: notes.slice(0, MEETING_LIMITS.NOTES_PER_ITEM).map((n) => clip(n, MEETING_LIMITS.NOTE_LINE)),
      ownerUserId: p && mentioned(p, body) ? p.id : null,
    })
  }
  for (const a of d.agenda) if (a.ownerUserId && !d.inside.includes(a.ownerUserId)) d.inside.push(a.ownerUserId)

  const take = typeof r.takeaways === "string" ? r.takeaways.trim() : ""
  if (take && grounded(take, body)) d.takeaways = clip(take, 2000)

  d.agenda = d.agenda.slice(0, MEETING_LIMITS.AGENDA)
  d.outside = d.outside.slice(0, MEETING_LIMITS.EXTERNAL)
  return d
}

/** Gemini 에 주는 응답 모양(responseSchema) */
export const MEETING_DRAFT_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: [...MEETING_KINDS], nullable: true },
    title: { type: "string", nullable: true },
    date: { type: "string", nullable: true },
    startTime: { type: "string", nullable: true },
    endTime: { type: "string", nullable: true },
    place: { type: "string", nullable: true },
    orgText: { type: "string", nullable: true },
    attendees: {
      type: "array",
      items: { type: "object", properties: { name: { type: "string" }, affiliation: { type: "string", nullable: true } }, required: ["name"] },
    },
    agenda: {
      type: "array",
      items: {
        type: "object",
        properties: { title: { type: "string" }, owner: { type: "string", nullable: true }, notes: { type: "array", items: { type: "string" } } },
        required: ["title"],
      },
    },
    takeaways: { type: "string", nullable: true },
  },
} as const

export function meetingDraftPrompt(body: string, people: Person[], today: string): string {
  return `다음은 채팅방에 「/회의록」 명령 뒤에 자유롭게 쓴 회의 기록입니다. 아래 칸으로 나눠 JSON 으로 주세요.

규칙:
- 글에 없는 내용은 절대 지어내지 마세요. 알 수 없는 칸은 null(배열은 [])로 두세요.
- kind: 내부 회의 "internal" · 외부 미팅 "external_meeting" · 행사·교육·세미나 "event" · 상담·방문 "consult". 글로 알 수 없으면 null.
- title: 글에 나온 회의 이름. 없으면 null.
- date: YYYY-MM-DD. 글에 날짜(「오늘」 · 「12/9」 등)가 있을 때만. 오늘은 ${today} 입니다.
- startTime · endTime: HH:MM(24시간). 글에 시각이 있을 때만.
- place: 장소. orgText: 상대 기관 · 회사 이름(외부 자리일 때).
- attendees: 글에 이름이 나온 참석자. 사내 사람은 아래 「사내 사람」 의 정식 이름으로, 밖의 사람은 글에 쓰인 이름 그대로. affiliation 은 글에 소속이 있을 때만.
- agenda: 이야기한 안건 목록. title 은 글의 표현을 살려 짧게, notes 는 그 안건의 세부 내용 줄들, owner 는 그 안건을 맡은 사내 사람 정식 이름(글에 있을 때만).
- takeaways: 외부 자리에서 「참고할 점」 으로 남길 내용(글에 있을 때만).

사내 사람: ${people.map((p) => p.name).join(", ") || "(없음)"}

글:
${body}`
}
