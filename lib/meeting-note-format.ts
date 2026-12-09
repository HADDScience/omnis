// 회의록 → 채팅 글 본문(맨 글자) · 시각 계산. 채팅 말풍선은 마크다운을 그리지 않아 ** · ### 를 쓰지 않는다(# 은 업무 언급으로 읽힌다). 시트의 미리보기(⑥)와 서버 저장이 같은 함수를 쓴다 — 미리본 것이 그대로 올라간다.
// 브라우저에서도 불러온다(prisma 없음). 모양은 과장님 웍스 회의록(사람별 안건 번호 목록 · 머리말 · 참고할 점)을 따른다.
import { MEETING_KIND_LABEL, isExternalKind, type MeetingNoteInput } from "@/lib/schemas/meeting-note"

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"]

/** "2026-12-09" → "2026.12.09(수)" */
export function meetingDateLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number)
  const wd = WEEKDAY[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${date.replaceAll("-", ".")}(${wd})`
}

/** 서울 기준 날짜 · 시각 → 시각. 시각이 없으면 그날 0시(서울) */
export function seoulInstant(date: string, time: string | null): Date {
  return new Date(`${date}T${time ?? "00:00"}:00+09:00`)
}

export interface MeetingFormatContext {
  /** 사내 참석자 · 안건 담당의 이름 */
  nameOf: (userId: string) => string
}

/** 글 본문 — 머리말(종류 · 제목 · 일시 · 장소 · 기관 · 참석) + 안건(내부 회의는 사람별) + 참고할 점 */
export function formatMeetingNote(note: MeetingNoteInput, ctx: MeetingFormatContext): string {
  const out: string[] = []
  out.push(`[회의록 · ${MEETING_KIND_LABEL[note.kind]}] ${note.title}`)

  const when = [meetingDateLabel(note.date), note.startTime ? `${note.startTime}${note.endTime ? `~${note.endTime}` : ""}` : null].filter(Boolean).join(" ")
  const head: string[] = [`- 일시: ${when}`]
  if (note.place) head.push(`- 장소: ${note.place}`)
  if (isExternalKind(note.kind) && note.orgText) head.push(`- 기관: ${note.orgText}`)
  const inside = note.attendees.flatMap((a) => ("userId" in a ? [ctx.nameOf(a.userId)] : []))
  const outside = note.attendees.flatMap((a) => ("name" in a ? [a.affiliation ? `${a.name}(${a.affiliation})` : a.name] : []))
  if (inside.length) head.push(`- 참석: ${inside.join(", ")}`)
  if (outside.length) head.push(`- 외부 참석: ${outside.join(", ")}`)
  out.push(head.join("\n"))

  const item = (n: number, a: MeetingNoteInput["agenda"][number]) =>
    [`${n}. ${a.title}`, ...a.notes.map((l) => `   - ${l}`)].join("\n")

  if (note.kind === "internal") {
    // 사람별 묶음 — 참석자 순서대로, 담당이 없는 안건은 맨 앞에 묶음 없이
    const order: (string | null)[] = [null]
    for (const a of note.attendees) if ("userId" in a) order.push(a.userId)
    for (const a of note.agenda) if (a.ownerUserId && !order.includes(a.ownerUserId)) order.push(a.ownerUserId)
    for (const owner of order) {
      const items = note.agenda.filter((a) => (a.ownerUserId ?? null) === owner)
      if (!items.length) continue
      const body = items.map((a, i) => item(i + 1, a)).join("\n")
      out.push(owner ? `[${ctx.nameOf(owner)}]\n${body}` : body)
    }
  } else {
    out.push(note.agenda.map((a, i) => item(i + 1, a)).join("\n"))
    if (note.takeaways) out.push(`참고할 점\n${note.takeaways}`)
  }
  return out.join("\n\n")
}

/** 공개 범위 — 방을 따른다. 전사방 글은 재직 구성원(internal), 1:1 · 단톡 글은 그 방 참여자(room:<id>, lib/objects/access.ts 토큰) */
export function meetingVisibility(room: { id: string; kind: "COMPANY" | "DM" | "GROUP" }): string {
  return room.kind === "COMPANY" ? "internal" : `room:${room.id}`
}

/** 안건 담당 · 참석자로 쓴 사람 id 전부 */
export function meetingUserIds(note: MeetingNoteInput): string[] {
  const ids = new Set<string>()
  for (const a of note.attendees) if ("userId" in a) ids.add(a.userId)
  for (const a of note.agenda) if (a.ownerUserId) ids.add(a.ownerUserId)
  return [...ids]
}
