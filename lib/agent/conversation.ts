// read_conversation — 이 실행의 대화방에서 앞 글 원문을 다시 읽는다(앱 AI 읽기 도구).
// 문맥 예산(lib/omnis-history.ts)에 들지 못한 사용자 글을 「다시 보내 주세요」 대신 DB 에서 읽어 오는 길.
// 방은 실행의 방으로 정해져 있다 — 모델이 다른 방을 고를 수 없다. 시험: lib/agent/conversation.test.ts
import { prisma } from "@/lib/db"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { kstLabel } from "@/lib/omnis-history"
import type { AgentToolSpec } from "./tools"

/** 한 번에 돌려주는 글자 수 — 넘으면 「더 있음」 과 이어 읽을 시각을 알려 준다 */
export const CONVERSATION_MAX_CHARS = 60_000
export const CONVERSATION_MAX_MESSAGES = 200
const MESSAGE_MAX_CHARS = 20_000

export const READ_CONVERSATION_SPEC: AgentToolSpec = {
  name: "read_conversation",
  description:
    "지금 이 대화방(사용자와 옴니스의 대화)의 앞 글 원문을 시간 순서대로 읽는다. " +
    "문맥에 「대화 문맥 안내」 가 있고 사용자가 앞서 보낸 글을 정리 · 요약 · 문서로 만들어 달라고 하면 먼저 이 도구로 원문을 모두 읽는다. " +
    "사용자에게 다시 보내 달라고 하지 않는다. 결과 끝에 「더 있음」 이 있으면 그 from 으로 이어 읽는다.",
  schema: {
    type: "object",
    properties: {
      from: { type: "string", description: "이 시각부터(서울, 「2026-12-09 13:40」). 생략하면 오늘 0시" },
      to: { type: "string", description: "이 시각까지(서울). 생략하면 지금" },
      who: { type: "string", enum: ["user", "all"], description: "user — 사용자가 쓴 글만(기본) · all — 옴니스 답도" },
      limit: { type: "integer", description: `최대 글 수. 기본 100, 최대 ${CONVERSATION_MAX_MESSAGES}` },
    },
  },
  risk: "read",
}

/** 「2026-12-09 13:40」 · 「2026-12-09」 · ISO → Date(서울 시각으로 읽는다). 못 읽으면 null */
export function parseKst(v: unknown): Date | null {
  if (typeof v !== "string" || !v.trim()) return null
  const s = v.trim()
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  if (m) {
    const [, y, mo, d, h = "0", mi = "0", se = "0"] = m
    return new Date(Date.UTC(+y, +mo - 1, +d, +h - 9, +mi, +se))
  }
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : new Date(t)
}

export interface ConversationRow {
  fromOmnis: boolean
  content: string
  at: Date
  files: string[]
}

/** 읽은 글 → 모델에게 줄 글. 순수 함수 */
export function formatConversation(rows: ConversationRow[], opts: { maxChars?: number; limitHit?: boolean } = {}): string {
  const maxChars = opts.maxChars ?? CONVERSATION_MAX_CHARS
  if (!rows.length) return "이 범위에 글이 없습니다."
  const out: string[] = []
  let used = 0
  let next: Date | null = null
  for (const r of rows) {
    const body = r.content.length > MESSAGE_MAX_CHARS ? `${r.content.slice(0, MESSAGE_MAX_CHARS)}…(글이 길어 앞부분만)` : r.content
    const files = r.files.length ? `\n(첨부: ${r.files.join(" · ")})` : ""
    const line = `[${kstLabel(r.at)} · ${r.fromOmnis ? "옴니스" : "사용자"}]\n${body}${files}`
    if (out.length && used + line.length > maxChars) {
      next = r.at
      break
    }
    out.push(line)
    used += line.length
  }
  const shown = out.length
  const tail = next
    ? `\n\n(더 있음 — ${rows.length - shown}개 남음. from="${kstLabel(next)}" 로 이어 읽으세요)`
    : opts.limitHit
      ? `\n\n(더 있음 — limit 에 닿았습니다. from="${kstLabel(rows.at(-1)!.at)}" 로 이어 읽으세요)`
      : ""
  return `글 ${shown}개(오래된 것부터)\n\n${out.join("\n\n")}${tail}`
}

function todayKst(): Date {
  const k = new Date(Date.now() + 9 * 3600_000)
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), -9))
}

export async function readConversation(roomId: string, args: Record<string, unknown>): Promise<string> {
  const from = parseKst(args.from) ?? todayKst()
  const to = parseKst(args.to) ?? new Date()
  if (args.from !== undefined && !parseKst(args.from)) return `오류: from 을 읽지 못했습니다 — 「2026-12-09 13:40」 꼴로 주세요.`
  const limit = Math.min(Math.max(Number(args.limit) || 100, 1), CONVERSATION_MAX_MESSAGES)
  const userOnly = args.who !== "all"
  const rows = await prisma.chatMessage.findMany({
    where: {
      roomId,
      deletedAt: null,
      createdAt: { gte: from, lte: to },
      ...(userOnly ? { authorId: { not: SYSTEM_USER_ID } } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: limit + 1,
    select: { content: true, authorId: true, createdAt: true, files: { select: { name: true } } },
  })
  const limitHit = rows.length > limit
  return formatConversation(
    rows.slice(0, limit).map((r) => ({ fromOmnis: r.authorId === SYSTEM_USER_ID, content: r.content, at: r.createdAt, files: r.files.map((f) => f.name) })),
    { limitHit },
  )
}
