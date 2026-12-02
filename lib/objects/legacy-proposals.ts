// 옛 제안 표(RecordProposal · CardProposal)의 PENDING 을 Proposal 로 옮기는 변환(P7, 결정 Q1 (b)) — 데이터 · 순수 함수만.
// 실행은 scripts/migrate-legacy-proposals.ts(건식 · 실행 · 되돌리기). 시험: lib/objects/legacy-proposals.test.ts
//
// - 같은 id 를 쓴다 — 옛 도구 · 화면 · 메모에 남은 제안 id 가 그대로 통한다. legacyRef(유일)가 다시 돌려도 겹치지 않게 막는다.
// - 근거(sourceRefs Json)는 Evidence 행이 된다. 메시지 근거는 옛 인용(앞 200자)을 지금 원문에서 다시 찾아 위치를 남긴다.
//   원문이 바뀌어 못 찾으면 옛 인용만 남기고 위치는 비운다. 글이 지워졌으면 goneAt 을 찍고 인용을 비운다.
// - 옛 표의 행은 고치지 않는다(이전 전 백업 겸 대조용). 판단된 옛 행은 옮기지 않고 정확도 계산에만 더한다.
import type { RecordGrade, RecordKind } from "@/generated/prisma/client"
import { payloadOf } from "@/lib/record-payload"
import { chatVisibility, messageEvidence, quoteHashOf, wholeSourceEvidence, type EvidenceDraft } from "./evidence"
import type { NewProposal } from "./proposal-store"
import { QUOTE_MAX } from "./records"

export interface LegacyRef {
  kind?: string
  id?: string
  label?: string
  at?: string
  quote?: string
}

export interface LegacyRecordRow {
  id: string
  kind: RecordKind
  grade: RecordGrade
  confidential: boolean
  title: string
  organizer: string | null
  occurredOn: Date | null
  periodRaw: string | null
  confidence: number
  reason: string
  sourceRefs: unknown
  original: unknown
  trigger: string
  triggerTaskId: string | null
  createdAt: Date
}

export interface LegacyCardRow {
  id: string
  cardId: string | null
  categoryId: string | null
  title: string
  content: unknown
  reason: string
  sourceRefs: unknown
  trigger: string
  triggerTaskId: string | null
  createdAt: Date
}

/** 근거 글 — 지금 DB 에 있는 모양(없으면 지워진 것) */
export interface SourceMessage {
  id: string
  content: string
  deleted: boolean
  room: { id: string; kind: string } | null
}

export interface MappedEvidence {
  drafts: EvidenceDraft[]
  /** 옛 인용을 지금 원문에서 못 찾음(원문이 고쳐짐) */
  quoteMissed: number
  /** 근거 글이 지워짐 */
  gone: number
}

const refsOf = (raw: unknown): LegacyRef[] => (Array.isArray(raw) ? (raw as LegacyRef[]).filter((r) => r && typeof r.id === "string") : [])

/** 옛 sourceRefs → Evidence 초안. now 는 지워진 글의 goneAt */
export function legacyEvidence(raw: unknown, msgs: ReadonlyMap<string, SourceMessage>, now: Date): MappedEvidence {
  const out: MappedEvidence = { drafts: [], quoteMissed: 0, gone: 0 }
  for (const r of refsOf(raw)) {
    if (r.kind === "task") {
      if (!out.drafts.some((d) => d.sourceKind === "task" && d.sourceId === r.id)) out.drafts.push(wholeSourceEvidence("task", r.id!, ["internal"]))
      continue
    }
    if (r.kind !== "message") continue
    const m = msgs.get(r.id!)
    if (!m || m.deleted) {
      out.gone++
      out.drafts.push({ ...wholeSourceEvidence("chat_message", r.id!, m ? chatVisibility(m.room) : ["internal"]), goneAt: now })
      continue
    }
    const vis = chatVisibility(m.room)
    const hit = r.quote ? messageEvidence(m, vis, r.quote) : messageEvidence(m, vis)
    if (hit) {
      out.drafts.push(hit)
      continue
    }
    // 원문이 고쳐져 옛 인용을 못 찾았다 — 옛 인용만 남긴다(위치는 모른다)
    out.quoteMissed++
    const q = (r.quote ?? "").trim().slice(0, QUOTE_MAX) || null
    out.drafts.push({ sourceKind: "chat_message", sourceId: r.id!, fieldKey: null, spanStart: null, spanEnd: null, quote: q, quoteHash: quoteHashOf(q), visibility: vis })
  }
  return out
}

/** 근거에 나오는 글 id — 스크립트가 한 번에 읽는다 */
export const legacyMessageIds = (raw: unknown) => refsOf(raw).filter((r) => r.kind === "message").map((r) => r.id!)

const legacyOriginal = (row: LegacyRecordRow) => {
  const o = (row.original ?? {}) as Partial<{ kind: RecordKind; grade: RecordGrade; confidential: boolean; title: string; occurredOn: string | null; organizer: string | null }>
  return payloadOf({
    kind: o.kind ?? row.kind,
    grade: o.grade ?? row.grade,
    confidential: o.confidential ?? row.confidential,
    title: o.title ?? row.title,
    occurredOn: typeof o.occurredOn === "string" && /^\d{4}-\d{2}-\d{2}/.test(o.occurredOn) ? new Date(`${o.occurredOn.slice(0, 10)}T00:00:00Z`) : o.occurredOn === null ? null : row.occurredOn,
    periodRaw: row.periodRaw,
    organizer: o.organizer !== undefined ? o.organizer : row.organizer,
  })
}

/** 옛 연혁 제안 한 건 → 새 제안. 근거가 하나도 없으면 null(근거 없는 제안은 없다) */
export function recordToProposal(row: LegacyRecordRow, ev: MappedEvidence): NewProposal | null {
  if (!ev.drafts.length) return null
  const payload = payloadOf({
    kind: row.kind,
    grade: row.grade,
    confidential: row.confidential,
    title: row.title,
    occurredOn: row.occurredOn,
    periodRaw: row.periodRaw,
    organizer: row.organizer,
  })
  return {
    id: row.id,
    legacyRef: `record:${row.id}`,
    createdAt: row.createdAt,
    typeKey: "record",
    op: "create",
    title: row.title,
    reason: row.reason,
    confidence: Math.min(1, Math.max(0, row.confidence)),
    payload: payload as unknown as Record<string, unknown>,
    original: legacyOriginal(row) as unknown as Record<string, unknown>,
    trigger: row.trigger,
    triggerRef: row.triggerTaskId ? `task:${row.triggerTaskId}` : null,
    evidence: ev.drafts,
  }
}

/**
 * 옛 카드 제안 한 건 → 새 제안. 고칠 카드가 지워져(cardId · categoryId 모두 없음) 반영할 곳이 없으면 stale 로 옮긴다 —
 * 목록의 확인 대기에는 나오지 않고 기록으로만 남는다.
 */
export function cardToProposal(row: LegacyCardRow, ev: MappedEvidence): NewProposal | null {
  if (!ev.drafts.length) return null
  const update = !!row.cardId
  const payload = { title: row.title, category: update ? null : row.categoryId, content: row.content ?? { sections: [] }, source_refs: refsOf(row.sourceRefs) }
  return {
    id: row.id,
    legacyRef: `card:${row.id}`,
    createdAt: row.createdAt,
    typeKey: "card",
    op: update ? "update" : "create",
    objectId: row.cardId,
    title: row.title,
    reason: row.reason,
    payload,
    trigger: row.trigger,
    triggerRef: row.triggerTaskId ? `task:${row.triggerTaskId}` : null,
    evidence: ev.drafts,
    ...(!update && !row.categoryId ? { status: "stale" } : {}),
  }
}
