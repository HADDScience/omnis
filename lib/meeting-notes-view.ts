// 회의록 화면(/omnis/meetings) · PDF 의 읽기 — 옴니스 코어 읽기 층(lib/objects/read.ts queryRows · getRow)을 지난다.
// 권한은 list_objects · get_object 와 같다: 유형 권한 → 공개 범위 미리 거르기 → 행마다 canSeeRow. 못 보는 것은 없는 것과 같다.
// 회의록 행이 보이면 그 겉 글(같은 방 글)도 보인다 — 공개 범위가 방을 따른다(lib/meeting-note-format.ts meetingVisibility).
import { prisma } from "@/lib/db"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { getRow, queryRows, type ReadCtx, type Row } from "@/lib/objects/read"
import { prismaObjectStore } from "@/lib/objects/store"
import type { Viewer } from "@/lib/objects/access"
import { meetingCardOf, meetingCardUserIds, type MeetingCard } from "@/lib/meeting-card"
import { MEETING_KINDS, type MeetingKind } from "@/lib/schemas/meeting-note"
import { CHAT_DELETED_TEXT } from "@/lib/constants"

export const MEETINGS_PAGE = 30
/** 본문 검색이 고르는 겉 글 상한 — 넘으면 최근 것부터 */
const BODY_MATCH_MAX = 300

export interface MeetingFilter {
  kind: MeetingKind | null
  /** 서울 날짜 YYYY-MM-DD */
  from: string | null
  to: string | null
  author: string | null
  q: string | null
  page: number
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || null

/** 주소 → 거르기. 어긋난 값은 버린다(오류 화면 대신 거르지 않은 목록) */
export function readMeetingFilter(sp: Record<string, string | string[] | undefined>): MeetingFilter {
  const kind = one(sp.kind)
  const from = one(sp.from)
  const to = one(sp.to)
  const page = Math.max(1, Math.floor(Number(one(sp.page)) || 1))
  return {
    kind: kind && (MEETING_KINDS as readonly string[]).includes(kind) ? (kind as MeetingKind) : null,
    from: from && DATE.test(from) ? from : null,
    to: to && DATE.test(to) ? to : null,
    author: one(sp.author),
    q: one(sp.q)?.slice(0, 100) ?? null,
    page,
  }
}

/** 거르기 → 코어 filters · anyOf(list_objects 와 같은 모양). 본문 검색으로 찾은 겉 글 id 를 받는다 */
export function meetingQuery(f: MeetingFilter, bodyMessageIds: string[]) {
  const filters: { field: string; op: string; value: string }[] = []
  if (f.kind) filters.push({ field: "kind", op: "eq", value: f.kind })
  if (f.from) filters.push({ field: "starts_at", op: "gte", value: `${f.from}T00:00:00+09:00` })
  if (f.to) filters.push({ field: "starts_at", op: "lte", value: `${f.to}T23:59:59+09:00` })
  if (f.author) filters.push({ field: "author", op: "eq", value: f.author })
  const anyOf = f.q
    ? [
        { field: "title", op: "contains", value: f.q },
        { field: "org_text", op: "contains", value: f.q },
        { field: "takeaways", op: "contains", value: f.q },
        ...(bodyMessageIds.length ? [{ field: "message_id", op: "in", value: bodyMessageIds.join(",") }] : []),
      ]
    : undefined
  return { filters, anyOf }
}

export interface MeetingListItem {
  id: string
  kind: MeetingKind
  kindLabel: string
  title: string
  when: string
  startsAt: string
  place: string | null
  orgText: string | null
  author: string
  /** 기사화 여부(press_plan) — 비면 미정 */
  pressLabel: string
}

const ctxOf = (viewer: Viewer): ReadCtx => ({ viewer, store: prismaObjectStore })

async function namesOf(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } })
  return new Map(users.map((u) => [u.id, u.name]))
}

function cardOf(row: Row, names: Map<string, string>): MeetingCard {
  return meetingCardOf(
    {
      id: String(row.id),
      kind: String(row.kind),
      title: String(row.title ?? ""),
      allDay: !!row.allDay,
      startsAt: row.startsAt as Date,
      endsAt: (row.endsAt as Date | null) ?? null,
      place: (row.place as string | null) ?? null,
      orgText: (row.orgText as string | null) ?? null,
      attendees: row.attendees,
      agenda: row.agenda,
      takeaways: (row.takeaways as string | null) ?? null,
      pressPlan: (row.pressPlan as string | null) ?? null,
    },
    (id) => names.get(id),
  )
}

/** 본문(겉 글)에 찾는 말이 든 회의록 글 id — 지운 글은 뺀다. 보이는지는 회의록 행이 코어에서 다시 본다 */
async function bodyMatches(q: string | null): Promise<string[]> {
  if (!q) return []
  const rows = await prisma.chatMessage.findMany({
    where: { deletedAt: null, meetingNote: { isNot: null }, content: { contains: q, mode: "insensitive" } },
    orderBy: { createdAt: "desc" },
    take: BODY_MATCH_MAX,
    select: { id: true },
  })
  return rows.map((r) => r.id)
}

export async function listMeetingNotes(viewer: Viewer, f: MeetingFilter): Promise<{ items: MeetingListItem[]; more: boolean } | { error: string }> {
  const { filters, anyOf } = meetingQuery(f, await bodyMatches(f.q))
  const r = await queryRows(
    { type: "meeting", filters, anyOf, sort: "-starts_at", skip: (f.page - 1) * MEETINGS_PAGE, take: MEETINGS_PAGE, inMax: BODY_MATCH_MAX },
    ctxOf(viewer),
  )
  if ("error" in r) return r
  // 겉 글을 지운 회의록은 채팅에서도 사라졌다 — 목록에서도 뺀다
  const gone = new Set(
    (
      await prisma.chatMessage.findMany({
        where: { id: { in: r.rows.map((x) => String(x.messageId)) }, deletedAt: { not: null } },
        select: { id: true },
      })
    ).map((m) => m.id),
  )
  const rows = r.rows.filter((x) => !gone.has(String(x.messageId)))
  const names = await namesOf(rows.flatMap((x) => [String(x.authorId), ...meetingCardUserIds({ attendees: x.attendees, agenda: x.agenda })]))
  return {
    more: r.more,
    items: rows.map((x) => {
      const c = cardOf(x, names)
      return {
        id: c.id,
        kind: c.kind,
        kindLabel: c.kindLabel,
        title: c.title,
        when: c.when,
        startsAt: (x.startsAt as Date).toISOString(),
        place: c.place,
        orgText: c.orgText,
        author: names.get(String(x.authorId)) ?? "",
        pressLabel: c.pressLabel,
      }
    }),
  }
}

/** 쓴 사람 거르기 칸의 사람 — 재직 구성원 */
export async function meetingAuthors(): Promise<{ id: string; name: string }[]> {
  return prisma.user.findMany({ where: ACTIVE_MEMBER_WHERE, select: { id: true, name: true }, orderBy: { name: "asc" } })
}

export interface MeetingDetail extends MeetingCard {
  startsAt: string
  author: string
  authorId: string
  createdAt: string
  /** 업무 스레드에서 썼으면 그 업무 이름 */
  taskTitle: string | null
  /** 사내 참석자 수 · 외부 참석자(이름 · 소속) — PDF 참석자 표 */
  people: { name: string; affiliation: string | null; inside: boolean }[]
  message: { id: string; content: string; deleted: boolean; files: { id: string; name: string; size: number; mimeType: string }[] }
}

export async function getMeetingNote(viewer: Viewer, id: string): Promise<MeetingDetail | null> {
  const got = await getRow("meeting", id, ctxOf(viewer))
  if (!got) return null
  const row = got.row
  const [msg, task] = await Promise.all([
    prisma.chatMessage.findUnique({
      where: { id: String(row.messageId) },
      select: { id: true, content: true, deletedAt: true, files: { select: { id: true, name: true, size: true, mimeType: true }, orderBy: { createdAt: "asc" } } },
    }),
    row.taskId ? prisma.task.findUnique({ where: { id: String(row.taskId) }, select: { name: true } }) : null,
  ])
  const names = await namesOf([String(row.authorId), ...meetingCardUserIds({ attendees: row.attendees, agenda: row.agenda })])
  const card = cardOf(row, names)
  const people: MeetingDetail["people"] = []
  for (const a of Array.isArray(row.attendees) ? row.attendees : []) {
    const o = (a ?? {}) as Record<string, unknown>
    if (typeof o.userId === "string") {
      const n = names.get(o.userId)
      if (n) people.push({ name: n, affiliation: null, inside: true })
    } else if (typeof o.name === "string" && o.name) {
      people.push({ name: o.name, affiliation: typeof o.affiliation === "string" && o.affiliation ? o.affiliation : null, inside: false })
    }
  }
  const deleted = !msg || !!msg.deletedAt
  return {
    ...card,
    startsAt: (row.startsAt as Date).toISOString(),
    author: names.get(String(row.authorId)) ?? "",
    authorId: String(row.authorId),
    createdAt: (row.createdAt as Date).toISOString(),
    taskTitle: task?.name ?? null,
    people,
    message: {
      id: String(row.messageId),
      content: deleted ? CHAT_DELETED_TEXT : msg.content,
      deleted,
      files: deleted ? [] : msg.files,
    },
  }
}
