// 옴니스 코어 제안 통합(P7) — 유형이 무엇이든 같은 목록 · 같은 판단. 화면 /proposals · 도구 list_proposals · decide_proposal ·
// 옛 도구(list_record_proposals · list_card_proposals · decide_*)가 모두 여기를 지난다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §5-3
//
// - 목록은 Proposal 표 하나에서 읽는다(옛 표의 PENDING 은 scripts/migrate-legacy-proposals.ts 가 옮긴다).
// - 보는 사람이 볼 수 없는 근거로 만든 제안은 목록 · 판단 모두에서 없는 것으로 본다(canSee, §2-4).
// - 판단은 유형 모듈에 넘긴다 — record → lib/record-proposals.ts, card → lib/card-proposals.ts.
//   유형 모듈이 없는 유형(P8 의 새 분류)은 아직 판단하지 않는다.
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { RECORD_KIND_LABEL } from "@/lib/schemas/company"
import {
  acceptRecordProposal,
  fieldsOf,
  loadTypeStats,
  rejectRecordProposal,
  revertRecordProposal,
  type ProposalEdits,
} from "@/lib/record-proposals"
import { acceptanceStats, applyProposal, cardPayloadOf, rejectProposal, revertProposal } from "@/lib/card-proposals"
import { canSee, type Viewer } from "./access"
import { getObjectType } from "./index"
import type { ProposalStatus } from "./records"

export const PROPOSAL_TYPE_KEYS = ["record", "card"] as const
export type ProposalTypeKey = (typeof PROPOSAL_TYPE_KEYS)[number]
export const isProposalType = (k: string): k is ProposalTypeKey => (PROPOSAL_TYPE_KEYS as readonly string[]).includes(k)

export type ProposalFilterStatus = "pending" | "decided" | "all"
export const VERDICTS = ["accept", "reject", "revert"] as const
export type Verdict = (typeof VERDICTS)[number]

export const STATUS_LABEL: Record<ProposalStatus, string> = {
  pending: "확인 대기",
  accepted: "채택",
  rejected: "거절",
  auto_applied: "자동 반영",
  superseded: "새 제안으로 대체",
  stale: "낡음",
}

/** 연혁 등급 — 종류 「주요」(MILESTONE)와 겹쳐 읽히지 않게 쓰임새로 부른다 */
export const GRADE_LABEL = { MAJOR: "기업현황카드 후보", GENERAL: "상세 연혁" } as const

export interface EvidenceView {
  sourceKind: string
  sourceId: string
  label: string
  quote: string | null
  href: string | null
  /** 원천이 지워지거나 가려졌다 */
  gone: boolean
}

export interface ProposalView {
  id: string
  typeKey: string
  typeLabel: string
  op: string
  /** 대상(update 의 대상 · 채택 뒤 생긴 것) */
  objectId: string | null
  status: ProposalStatus
  title: string
  reason: string
  confidence: number | null
  /** 화면 머리에 붙이는 값 — 연혁: 날짜 · 종류 · 등급 · 대외비, 카드: 새 카드 · 분류 */
  chips: { text: string; tone?: "strong" | "warn" }[]
  /** 카드 본문 섹션 · 연혁 주관 같은 몸통 */
  body: { title: string; text: string }[]
  /** 판단 대상 — 채택 뒤 생긴 연혁 · 고칠 카드 */
  target: { label: string; href: string } | null
  task: { id: string; slug: string; name: string } | null
  evidence: EvidenceView[]
  payload: Record<string, unknown>
  edited: boolean
  needsWiden: boolean
  decidedBy: string | null
  createdAt: string
  decidedAt: string | null
  revertedAt: string | null
  /** 할 수 있는 판단 */
  verdicts: Verdict[]
  /** 고쳐서 채택할 수 있는 칸(연혁만) */
  editable: boolean
}

export interface StatGroupView {
  label: string
  decided: number
  matched: number
  rate: number | null
  streak: number
  auto: boolean
}

export interface TypeStatsView {
  typeKey: ProposalTypeKey
  typeLabel: string
  pending: number
  /** 자동 반영 기준 한 줄 */
  rule: string
  groups: StatGroupView[]
}

const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null)
const kstDay = (d: Date) => d.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 10)

const verdictsOf = (status: string, revertedAt: Date | null): Verdict[] =>
  status === "pending" ? ["accept", "reject"] : (status === "accepted" || status === "auto_applied") && !revertedAt ? ["revert"] : []

type Row = Awaited<ReturnType<typeof fetchRows>>[number]

function fetchRows(where: Prisma.ProposalWhereInput, take: number) {
  return prisma.proposal.findMany({
    where,
    orderBy: [{ decidedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
    take,
    include: { evidence: { orderBy: [{ sourceKind: "desc" }, { spanStart: "asc" }] } },
  })
}

/** 근거 · 대상 · 사람 이름을 한 번에 읽어 화면 모양으로 */
async function toViews(rows: Row[]): Promise<ProposalView[]> {
  const ids = (kind: string) => [...new Set(rows.flatMap((r) => r.evidence.filter((e) => e.sourceKind === kind).map((e) => e.sourceId)))]
  const taskRefs = [...new Set(rows.map((r) => r.triggerRef).filter((x): x is string => !!x?.startsWith("task:")).map((x) => x.slice(5)))]
  const recordIds = rows.filter((r) => r.typeKey === "record" && r.objectId).map((r) => r.objectId!)
  const cardIds = rows.filter((r) => r.typeKey === "card" && r.objectId).map((r) => r.objectId!)
  const categoryIds = rows.filter((r) => r.typeKey === "card").map((r) => cardPayloadOf(r.payload).category).filter((x): x is string => !!x)
  const userIds = rows.map((r) => r.decidedById).filter((x): x is string => !!x)
  const [msgs, tasks, records, cards, categories, users] = await Promise.all([
    prisma.chatMessage.findMany({ where: { id: { in: ids("chat_message") } }, select: { id: true, createdAt: true, deletedAt: true, author: { select: { name: true } } } }),
    prisma.task.findMany({ where: { id: { in: [...ids("task"), ...taskRefs] } }, select: { id: true, slug: true, name: true } }),
    prisma.companyRecord.findMany({ where: { id: { in: recordIds } }, select: { id: true, title: true } }),
    prisma.omnisCard.findMany({ where: { id: { in: cardIds } }, select: { id: true, title: true, category: { select: { name: true } } } }),
    prisma.omnisCategory.findMany({ where: { id: { in: categoryIds } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
  ])
  const msgMap = new Map(msgs.map((m) => [m.id, m]))
  const taskMap = new Map(tasks.map((t) => [t.id, t]))
  const recordMap = new Map(records.map((r) => [r.id, r]))
  const cardMap = new Map(cards.map((c) => [c.id, c]))
  const catMap = new Map(categories.map((c) => [c.id, c.name]))
  const userMap = new Map(users.map((u) => [u.id, u.name]))

  return rows.map((r) => {
    const evidence: EvidenceView[] = r.evidence.map((e) => {
      if (e.sourceKind === "task") {
        const t = taskMap.get(e.sourceId)
        return { sourceKind: e.sourceKind, sourceId: e.sourceId, label: t ? `#${t.slug} ${t.name}` : "업무", quote: e.quote, href: t ? `/tasks/${t.id}` : null, gone: !t || !!e.goneAt }
      }
      if (e.sourceKind === "chat_message") {
        const m = msgMap.get(e.sourceId)
        return {
          sourceKind: e.sourceKind,
          sourceId: e.sourceId,
          label: m ? `${m.author.name} ${kstDay(m.createdAt)}` : "지워진 글",
          quote: m && !m.deletedAt && !e.goneAt ? e.quote : null,
          href: null,
          gone: !m || !!m.deletedAt || !!e.goneAt,
        }
      }
      return { sourceKind: e.sourceKind, sourceId: e.sourceId, label: e.sourceKind, quote: e.quote, href: null, gone: !!e.goneAt }
    })
    const taskId = r.triggerRef?.startsWith("task:") ? r.triggerRef.slice(5) : null
    const task = taskId ? (taskMap.get(taskId) ?? null) : null
    const status = r.status as ProposalStatus
    const base = {
      id: r.id,
      typeKey: r.typeKey,
      typeLabel: getObjectType(r.typeKey)?.label ?? r.typeKey,
      op: r.op,
      objectId: r.objectId,
      status,
      reason: r.reason,
      confidence: r.confidence,
      task,
      evidence,
      payload: r.payload as Record<string, unknown>,
      edited: r.edited,
      needsWiden: r.needsWiden,
      decidedBy: r.decidedById ? (userMap.get(r.decidedById) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      decidedAt: r.decidedAt?.toISOString() ?? null,
      revertedAt: r.revertedAt?.toISOString() ?? null,
      verdicts: isProposalType(r.typeKey) ? verdictsOf(r.status, r.revertedAt) : [],
    }
    if (r.typeKey === "record") {
      const f = fieldsOf(r.payload)
      const rec = r.objectId ? recordMap.get(r.objectId) : undefined
      return {
        ...base,
        title: f.title,
        chips: [
          // 채택된 연혁을 고치는 제안(C3) — 채택하면 새 줄이 아니라 그 줄이 바뀐다
          ...(r.op === "update" ? [{ text: "고치기", tone: "warn" as const }] : []),
          { text: ymd(f.occurredOn)?.replaceAll("-", ".") ?? f.periodRaw ?? "날짜 모름" },
          { text: RECORD_KIND_LABEL[f.kind] },
          { text: GRADE_LABEL[f.grade], tone: f.grade === "MAJOR" ? ("strong" as const) : undefined },
          ...(f.confidential ? [{ text: "대외비", tone: "warn" as const }] : []),
        ],
        body: f.organizer ? [{ title: "주관", text: f.organizer }] : [],
        target: rec ? { label: r.op === "update" && status === "pending" ? `지금 연혁 「${rec.title}」` : "연혁에서 보기", href: `/omnis/records#rec-${rec.id}` } : null,
        editable: status === "pending",
      }
    }
    if (r.typeKey === "card") {
      const pl = cardPayloadOf(r.payload)
      const card = r.objectId ? cardMap.get(r.objectId) : undefined
      const cat = r.op === "update" ? card?.category.name : pl.category ? catMap.get(pl.category) : undefined
      return {
        ...base,
        title: pl.title ?? r.title,
        chips: [{ text: r.op === "update" ? `고치기 · ${cat ?? "분류 없음"}` : `새 카드 · ${cat ?? "분류 없음"}` }],
        body: (pl.content?.sections ?? []).map((s) => ({ title: s.title ?? "", text: s.body ?? "" })),
        target: card ? { label: r.op === "update" && status === "pending" ? `지금 카드 「${card.title}」` : "카드 보기", href: `/omnis/${card.id}` } : null,
        editable: false,
      }
    }
    return { ...base, title: r.title, chips: [], body: [], target: null, editable: false }
  })
}

/**
 * 통합 목록 — 보는 사람이 볼 수 있는 것만. type 을 비우면 모든 유형.
 * 확인 대기는 만든 순서(연혁만 보면 사건 날짜 순 — 연혁은 시간 순으로 봐야 빠진 것이 보인다), 처리한 것은 판단 순.
 */
export async function listProposals(
  viewer: Viewer,
  filter: { type?: string | null; status?: ProposalFilterStatus; limit?: number } = {}
): Promise<{ proposals: ProposalView[]; pending: Record<string, number> }> {
  const status = filter.status ?? "pending"
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100)
  const typeWhere = filter.type ? { typeKey: filter.type } : {}
  const statusWhere =
    status === "pending" ? { status: "pending" } : status === "decided" ? { status: { in: ["accepted", "rejected", "auto_applied"] } } : {}
  // 공개 범위는 앱에서 거른다(배열 부분집합을 DB 에서 바로 묻지 않는다) — 넉넉히 읽고 거른 뒤 자른다
  const [rows, pendingRows] = await Promise.all([
    fetchRows({ ...typeWhere, ...statusWhere }, limit * 3),
    prisma.proposal.findMany({ where: { status: "pending" }, select: { typeKey: true, visibility: true } }),
  ])
  let visible = rows.filter((r) => canSee(viewer, r.visibility))
  if (status === "pending") {
    const dateKey = (r: Row) => (r.typeKey === "record" ? (fieldsOf(r.payload).occurredOn?.getTime() ?? -Infinity) : -Infinity)
    visible = [...visible].sort((a, b) =>
      filter.type === "record" ? dateKey(b) - dateKey(a) || b.createdAt.getTime() - a.createdAt.getTime() : b.createdAt.getTime() - a.createdAt.getTime()
    )
  }
  const pending: Record<string, number> = {}
  for (const p of pendingRows) if (canSee(viewer, p.visibility)) pending[p.typeKey] = (pending[p.typeKey] ?? 0) + 1
  return { proposals: await toViews(visible.slice(0, limit)), pending }
}

/** 유형별 정확도 · 자동 반영 상태 */
export async function proposalStats(type?: string | null): Promise<TypeStatsView[]> {
  const out: TypeStatsView[] = []
  if (!type || type === "record") {
    const [stats, pending] = await Promise.all([loadTypeStats(), prisma.proposal.count({ where: { typeKey: "record", status: "pending" } })])
    const r = getObjectType("record")!.autoApply!
    out.push({
      typeKey: "record",
      typeLabel: getObjectType("record")!.label,
      pending,
      rule: `종류 × 등급별 판단 ${r.minDecided}건 · 원안 채택 ${Math.round(r.minRate * 100)}% · 최근 ${r.streak}건 연속이면 자동 등록. 기업현황카드 후보 · 대외비는 늘 사람이 본다`,
      groups: stats.map((s) => ({ label: `${RECORD_KIND_LABEL[s.kind]} · ${GRADE_LABEL[s.grade]}`, decided: s.decided, matched: s.matched, rate: s.rate, streak: s.streak, auto: s.auto })),
    })
  }
  if (!type || type === "card") {
    const s = await acceptanceStats()
    out.push({
      typeKey: "card",
      typeLabel: getObjectType("card")!.label,
      pending: s.pending,
      rule: `최근 ${s.thresholds.window}건 중 판단 ${s.thresholds.minDecided}건 · 수락 ${Math.round(s.thresholds.minRate * 100)}% 이상이면 자동 반영`,
      groups: [{ label: "지식 카드", decided: s.decided, matched: s.accepted, rate: s.rate, streak: 0, auto: s.auto }],
    })
  }
  return out
}

/** 한 건 — 볼 수 없으면 null */
export async function getProposalView(viewer: Viewer, id: string): Promise<ProposalView | null> {
  const row = await prisma.proposal.findUnique({ where: { id }, include: { evidence: { orderBy: [{ sourceKind: "desc" }, { spanStart: "asc" }] } } })
  if (!row || !canSee(viewer, row.visibility)) return null
  return (await toViews([row]))[0]
}

export type DecideResult = { ok: true; text: string; objectId?: string } | { ok: false; error: string }

/**
 * 판단 하나. edits 는 연혁만(고쳐서 채택 — 정확도에서는 원안과 다름으로 센다).
 * 볼 수 없는 제안은 찾지 못한 것으로 답한다.
 */
export async function decideProposal(
  viewer: Viewer,
  id: string,
  verdict: Verdict,
  opts: { userId: string; edits?: ProposalEdits } = { userId: "" }
): Promise<DecideResult> {
  const p = await prisma.proposal.findUnique({ where: { id }, select: { typeKey: true, visibility: true } })
  if (!p || !canSee(viewer, p.visibility)) return { ok: false, error: "제안을 찾지 못했습니다" }
  if (!(VERDICTS as readonly string[]).includes(verdict)) return { ok: false, error: "판단은 accept · reject · revert 중 하나입니다" }
  const edits = opts.edits && Object.keys(opts.edits).length ? opts.edits : undefined
  if (p.typeKey === "record") {
    if (verdict === "accept") {
      const r = await acceptRecordProposal(id, { userId: opts.userId, edits })
      return "error" in r ? { ok: false, error: r.error } : { ok: true, text: edits ? "고쳐서 연혁에 넣었습니다" : "연혁에 넣었습니다", objectId: r.recordId }
    }
    const r = verdict === "reject" ? await rejectRecordProposal(id, opts.userId) : await revertRecordProposal(id, opts.userId)
    return "error" in r ? { ok: false, error: r.error } : { ok: true, text: verdict === "reject" ? "제외했습니다" : "되돌렸습니다 — 만든 연혁을 지웠습니다" }
  }
  if (p.typeKey === "card") {
    if (edits) return { ok: false, error: "카드 제안은 고쳐서 채택할 수 없습니다 — 채택한 뒤 카드에서 고치세요" }
    if (verdict === "accept") {
      const r = await applyProposal(id, { userId: opts.userId })
      return "error" in r ? { ok: false, error: r.error } : { ok: true, text: "카드에 반영했습니다", objectId: r.cardId }
    }
    const r = verdict === "reject" ? await rejectProposal(id, opts.userId) : await revertProposal(id, opts.userId)
    return "error" in r ? { ok: false, error: r.error } : { ok: true, text: verdict === "reject" ? "거절했습니다" : "되돌렸습니다" }
  }
  return { ok: false, error: `「${p.typeKey}」 제안은 아직 판단할 수 없습니다` }
}

// ─── 도구 글 ────────────────────────────────────────────────────

const pct = (r: number | null) => (r === null ? "-" : `${Math.round(r * 100)}%`)

/** list_proposals 와 옛 list_record_proposals · list_card_proposals 가 같은 글을 낸다 */
export function proposalsText(views: ProposalView[], stats: TypeStatsView[], status: ProposalFilterStatus): string {
  const head = stats.map((s) => {
    const groups = s.groups.filter((g) => g.decided > 0 || s.typeKey === "card")
    return [
      `${s.typeLabel} — 확인 대기 ${s.pending}건 · ${s.rule}`,
      ...groups.map((g) => `  ${g.label}: 판단 ${g.decided} · 원안 채택 ${g.matched} (${pct(g.rate)})${s.typeKey === "record" ? ` · 연속 ${g.streak}` : ""}${g.auto ? " → 자동 반영 중" : ""}`),
    ].join("\n")
  })
  const label = status === "pending" ? "확인 대기" : status === "decided" ? "처리한" : "모든"
  if (!views.length) return [...head, `${label} 제안이 없습니다.`].join("\n")
  const lines = views.map((v) => {
    const quotes = v.evidence.filter((e) => e.quote).slice(0, 2)
    return [
      `- proposal=${v.id} · ${v.typeLabel} · ${STATUS_LABEL[v.status]}${v.edited ? "(고쳐서)" : ""}${v.revertedAt ? "(되돌림)" : ""}${v.decidedBy ? ` · 판단 ${v.decidedBy}` : ""}`,
      `  ${v.chips.map((c) => c.text).join(" · ")} · ${v.title}`,
      `  ${v.confidence !== null ? `확신 ${Math.round(v.confidence * 100)}% · ` : ""}${v.reason.replace(/\s+/g, " ").slice(0, 160)}${v.task ? ` · #${v.task.slug}` : ""}${v.needsWiden ? " · 근거가 좁음(늘 사람이 봄)" : ""}`,
      ...quotes.map((e) => `  > ${e.label}: ${(e.quote ?? "").replace(/\s+/g, " ").slice(0, 120)}`),
    ].join("\n")
  })
  return [...head, `${label} 제안 ${views.length}건 — 판단은 decide_proposal(proposal, action)`, ...lines].join("\n")
}
