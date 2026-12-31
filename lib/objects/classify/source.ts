// 분류 한 번에 읽을 것 — 전부 읽기만. db 를 받아, 운영을 READ ONLY 트랜잭션으로 읽는 건식 스크립트도 같은 함수를 쓴다.
import type { Prisma, PrismaClient, RecordKind } from "@/generated/prisma/client"
import { NOT_FORWARDED_WHERE, PUBLIC_MESSAGE_WHERE } from "@/lib/chat-rooms"
import { fieldsOf } from "@/lib/record-payload"
import { kstMonthStart } from "@/lib/ai-budget-rules"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import type { ClassifySource } from "./config"
import type { ClassifyMsg } from "./filter"
import { countByKind, lastUntil, type OutsideSummary } from "./outside"

type Db = Prisma.TransactionClient | PrismaClient

export const CLASSIFY_ENTITY = "CLASSIFY"
export const CLASSIFY_RUN_ACTION = "classify.run"
export const CLASSIFY_DAY_ACTION = "classify.daily"
/** Proposal.trigger — 하루 상한을 셀 때 쓴다 */
export const CLASSIFY_TRIGGER = "classify"

const DAY_MS = 86_400_000
const KST = 9 * 3600_000
export const kstDayStartOf = (d: Date) => new Date(Math.floor((d.getTime() + KST) / DAY_MS) * DAY_MS - KST)

export interface KnownRecordProposal {
  /** 옛 표에서 옮기지 않은 것은 null — 묶을(superseded) 수 없고 대조에만 쓴다 */
  id: string | null
  status: string
  title: string
  date: Date | null
  kind: RecordKind
  proxy: Date | null
}

export interface ClassifyInput {
  since: Date
  until: Date
  msgs: ClassifyMsg[]
  /** 이미 제안 근거로 쓴 글 */
  used: Set<string>
  /** 지난 분류 실행(dry · on)에서 본 글 */
  seen: Set<string>
  records: { title: string; date: Date | null; kind: string }[]
  proposals: KnownRecordProposal[]
  /** 비밀 표시 글(앞 45일 · 뒤 7일) — lib/record-proposals.ts secretSignals 와 같은 규칙 */
  secrets: { text: string; task: string | null; at: Date }[]
  /** 오늘(한국 날짜) 분류가 만든 제안 수 */
  todayCreated: number
  /** 이번 달 회사 AI 사용(원) */
  monthKrw: number
  /**
   * 글마다 처리(C2)의 앞 맥락 — 사실 뽑기에 함께 넣지만 처리할 글은 아니다.
   * 단계 A 를 거치지 않고, 본 글(seen)에 넣지 않는다. 있으면 msgs 의 짧은 대답도 거르지 않는다. 새벽 분류는 넣지 않는다
   */
  context?: ClassifyMsg[]
  /** 같은 범위에 원천(수집이 켜진 방) 밖에 쓰인 글 수 — 실행 기록에만 남긴다(C0). 분류에는 쓰지 않는다 */
  outside?: OutsideSummary
}

/**
 * 분류가 읽는 글의 방 조건(새벽 분류 · 글마다 처리가 같이 쓴다).
 * - 방별 수집(ChatRoom.collect, 2026-12-08): 수집이 켜진 전사방 · 단톡방 · 1:1 의 글. 값이 없으면 전사방만 켬(lib/room-collect-rules.ts).
 *   단톡방 · 1:1 은 옴니스의 답(작성자 system · 카톡 화자 없음)을 뺀다 — 카톡 바깥 사람 글은 남는다. 전사방은 지금까지처럼 모든 글
 * - omnis: 옴니스 1:1 방의 본인 글. 옴니스의 답(작성자 system)은 빼고, 방 만든 사람이 쓴 글만
 * 사람 1:1 · 단톡방은 방에서 켰을 때만 넣는다(2026-12-04 결정 — 상대가 동의하지 않은 내용이 전사에 공개될 수 있다 — 을 방 참여자가 정하게 바꿨다).
 * 전사방 밖 글로 만든 제안은 근거 범위가 room:<방> 이라 그 방 사람만 보고, needsWiden 이라 자동 승인하지 않는다(pipeline 단계 E).
 */
export function sourceWhere(sources: readonly ClassifySource[]): Prisma.ChatMessageWhereInput {
  const parts: Prisma.ChatMessageWhereInput[] = [
    { room: { kind: "COMPANY", OR: [{ collect: null }, { collect: true }] } },
    // 옴니스의 답 = 작성자 system 이면서 카톡 화자가 없는 글. 카톡에서 옮긴 바깥 사람 글도 작성자가 system 이라 화자로 가린다
    { room: { kind: { in: ["GROUP", "DM"] }, collect: true }, NOT: { authorId: SYSTEM_USER_ID, externalSpeakerId: null } },
  ]
  if (sources.includes("omnis")) parts.push({ room: { kind: "OMNIS_DM" }, authorId: { not: SYSTEM_USER_ID }, externalSpeakerId: null })
  // 전달한 글은 원래 글에서 이미 읽었다 — 두 번 분류하지 않는다(2026-12-31)
  return { OR: parts, ...NOT_FORWARDED_WHERE }
}

export async function loadClassifyInput(
  db: Db,
  opts: {
    since: Date
    until: Date
    now: Date
    lookbackDays: number
    sources?: readonly ClassifySource[]
    /** 이 글들만(글마다 처리, C2). 원천 조건은 그대로 건다 — 원천 밖 글이면 비어 나온다 */
    onlyIds?: readonly string[]
    /** 채팅 글이 아닌 원천(메일, lib/objects/collect/mail.ts) — 채팅을 읽지 않고 이 글들을 쓴다. 원천 밖 글 수는 세지 않는다 */
    msgs?: readonly ClassifyMsg[]
  }
): Promise<ClassifyInput> {
  const { since, until, now } = opts
  const source = sourceWhere(opts.sources ?? ["company"])
  const rows = opts.msgs ? [] : await db.chatMessage.findMany({
    // 원천 글만 — 다른 방 글은 참여자만 본다. 제안 목록은 근거 범위로 거르지만 모델에 넘기지 않는 편이 낫다
    where: { AND: [source, { createdAt: { gte: since, lt: until }, kind: "NORMAL", deletedAt: null }, ...(opts.onlyIds ? [{ id: { in: [...opts.onlyIds] } }] : [])] },
    orderBy: { createdAt: "asc" },
    take: 5000,
    select: {
      id: true,
      content: true,
      createdAt: true,
      author: { select: { name: true } },
      externalSpeaker: { select: { name: true } },
      task: { select: { name: true } },
      room: { select: { id: true, kind: true } },
    },
  })
  const msgs: ClassifyMsg[] = opts.msgs ? [...opts.msgs] : rows.map((m) => ({
    id: m.id,
    at: m.createdAt,
    author: m.externalSpeaker?.name ?? m.author.name,
    content: m.content,
    task: m.task?.name ?? null,
    room: m.room,
  }))
  const ids = msgs.map((m) => m.id)
  const first = msgs[0]?.at ?? since
  const last = msgs.at(-1)?.at ?? until

  const [usedRows, runs, records, props, legacy, movedRows, secretRows, todayCreated, month] = await Promise.all([
    ids.length ? db.evidence.findMany({ where: { sourceKind: "chat_message", sourceId: { in: ids } }, select: { sourceId: true } }) : Promise.resolve([]),
    db.activityLog.findMany({
      where: { entity: CLASSIFY_ENTITY, action: CLASSIFY_RUN_ACTION, createdAt: { gte: new Date(now.getTime() - (opts.lookbackDays + 2) * DAY_MS) } },
      select: { metadata: true },
    }),
    db.companyRecord.findMany({
      // 사건 날짜는 대화 날짜와 다를 수 있다 — 1년 앞뒤(lib/record-proposals.ts existingNearby 와 같다)
      where: { OR: [{ startsOn: { gte: new Date(first.getTime() - 365 * DAY_MS), lte: new Date(last.getTime() + 365 * DAY_MS) } }, { startsOn: null }] },
      select: { title: true, startsOn: true, kind: true },
    }),
    db.proposal.findMany({
      where: { typeKey: "record", status: { in: ["pending", "accepted", "rejected", "auto_applied"] } },
      select: { id: true, status: true, payload: true, evidence: { where: { sourceKind: "chat_message" }, select: { sourceId: true } } },
    }),
    db.recordProposal.findMany({
      where: { status: { in: ["PENDING", "ACCEPTED", "REJECTED", "AUTO_APPLIED"] } },
      select: { id: true, status: true, title: true, occurredOn: true, kind: true, sourceRefs: true },
    }),
    db.proposal.findMany({ where: { legacyRef: { startsWith: "record:" } }, select: { legacyRef: true } }),
    db.chatMessage.findMany({
      where: {
        ...PUBLIC_MESSAGE_WHERE,
        createdAt: { gte: new Date(first.getTime() - 45 * DAY_MS), lte: new Date(last.getTime() + 7 * DAY_MS) },
        kind: "NORMAL",
        deletedAt: null,
        OR: ["대외비", "비밀", "비공개", "공개하지", "공개 X", "공개x", "외부에"].map((w) => ({ content: { contains: w } })),
      },
      take: 200,
      select: { content: true, createdAt: true, task: { select: { name: true } } },
    }),
    db.proposal.count({ where: { trigger: CLASSIFY_TRIGGER, createdAt: { gte: kstDayStartOf(now) } } }),
    db.aiUsage.aggregate({ where: { createdAt: { gte: kstMonthStart(now) } }, _sum: { costKrw: true } }),
  ])

  const prev = lastUntil(runs.map((r) => r.metadata))
  // 원천 밖 글 수(C0)는 새벽 분류의 기록에만 — 글마다 처리는 세지 않는다
  const outside = opts.onlyIds || opts.msgs ? undefined : await countOutside(db, since, until, prev, source)

  const seen = new Set<string>()
  for (const r of runs) for (const id of ((r.metadata as { seen?: unknown } | null)?.seen as string[] | undefined) ?? []) if (typeof id === "string") seen.add(id)

  // 제안의 근거 대화 날짜(날짜 없는 후보끼리 대조할 때)
  const evIds = props.flatMap((p) => p.evidence.map((e) => e.sourceId))
  const at = new Map(
    (evIds.length ? await db.chatMessage.findMany({ where: { id: { in: evIds } }, select: { id: true, createdAt: true } }) : []).map((m) => [m.id, m.createdAt])
  )
  const dayOf = (d: Date) => new Date(`${d.toISOString().slice(0, 10)}T00:00:00Z`)
  const moved = new Set(movedRows.map((r) => r.legacyRef!.slice("record:".length)))
  const proxyOf = (refs: unknown): Date | null => {
    const a = Array.isArray(refs) ? (refs as { at?: string }[]).find((r) => typeof r?.at === "string")?.at : undefined
    return a ? new Date(`${a}T00:00:00Z`) : null
  }
  const proposals: KnownRecordProposal[] = [
    ...props.map((p) => {
      const f = fieldsOf(p.payload)
      const times = p.evidence.map((e) => at.get(e.sourceId)?.getTime()).filter((x): x is number => x !== undefined)
      return { id: p.id, status: p.status, title: f.title, date: f.occurredOn, kind: f.kind, proxy: times.length ? dayOf(new Date(Math.min(...times))) : null }
    }),
    ...legacy
      .filter((p) => !moved.has(p.id))
      .map((p) => ({ id: null, status: p.status.toLowerCase(), title: p.title, date: p.occurredOn, kind: p.kind, proxy: proxyOf(p.sourceRefs) })),
  ]

  return {
    since,
    until,
    msgs,
    used: new Set(usedRows.map((r) => r.sourceId)),
    seen,
    records: records.map((r) => ({ title: r.title, date: r.startsOn, kind: r.kind })),
    proposals,
    secrets: secretRows.map((r) => ({ text: r.content.slice(0, 300), task: r.task?.name ?? null, at: r.createdAt })),
    todayCreated,
    monthKrw: Number(month._sum.costKrw ?? 0),
    outside,
  }
}

/** 원천 밖 글 — 원천과 같은 조건(보통 글 · 지우지 않은 글)에서 원천에 들지 않은 것. 방 종류별로 센다 */
async function countOutside(db: Db, since: Date, until: Date, prev: Date | null, source: Prisma.ChatMessageWhereInput): Promise<OutsideSummary> {
  const where = (from: Date): Prisma.ChatMessageWhereInput => ({ AND: [{ createdAt: { gte: from, lt: until }, kind: "NORMAL", deletedAt: null }, { NOT: source }] })
  const from = prev && prev > since ? prev : since
  const [all, fresh] = await Promise.all([
    db.chatMessage.groupBy({ by: ["roomId"], where: where(since), _count: { _all: true } }),
    from > since ? db.chatMessage.groupBy({ by: ["roomId"], where: where(from), _count: { _all: true } }) : null,
  ])
  const ids = all.map((r) => r.roomId)
  const kinds = new Map((ids.length ? await db.chatRoom.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true } }) : []).map((r) => [r.id, r.kind as string]))
  const byKind = (rows: { roomId: string; _count: { _all: number } }[]) => countByKind(rows.map((r) => ({ kind: kinds.get(r.roomId) ?? "?", n: r._count._all })))
  const window = byKind(all)
  return { window, fresh: fresh ? byKind(fresh) : window, prevUntil: prev?.toISOString() ?? null }
}
