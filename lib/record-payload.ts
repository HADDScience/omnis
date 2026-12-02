// 연혁 제안 값 — 옛 모양(enum · Date) ↔ 옴니스 코어 Proposal.payload(칸 키 · 선택지 키 · YYYY-MM-DD).
// prisma 를 들이지 않는다 — lib/record-proposals.ts · 이전 스크립트 · 시험이 함께 쓴다.
import type { RecordGrade, RecordKind } from "@/generated/prisma/client"
import { RECORD_KINDS } from "@/lib/schemas/company"
import { fromLegacyOption, toLegacyOption } from "@/lib/objects/index"

export interface ProposalFields {
  kind: RecordKind
  grade: RecordGrade
  confidential: boolean
  title: string
  occurredOn: Date | null
  periodRaw: string | null
  organizer: string | null
}

/** Proposal.payload — 옴니스 코어 칸 키(종류는 선택지 키 award …, 등급 · 대외비는 제안에만 있는 칸) */
export interface RecordPayload {
  title: string
  kind: string
  grade: "major" | "general"
  confidential: boolean
  starts_on: string | null
  period_raw: string | null
  organizer: string | null
}

export const ymdOf = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null)
export const dateOf = (s: unknown) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null)

export function payloadOf(f: ProposalFields): RecordPayload {
  return {
    title: f.title,
    kind: fromLegacyOption("record_kind", f.kind) ?? f.kind.toLowerCase(),
    grade: f.grade === "MAJOR" ? "major" : "general",
    confidential: f.confidential,
    starts_on: ymdOf(f.occurredOn),
    period_raw: f.periodRaw,
    organizer: f.organizer,
  }
}

export function fieldsOf(raw: unknown): ProposalFields {
  const p = (raw ?? {}) as Partial<RecordPayload>
  const kind = (toLegacyOption("record_kind", String(p.kind ?? "")) ?? String(p.kind ?? "").toUpperCase()) as RecordKind
  return {
    kind: RECORD_KINDS.includes(kind) ? kind : "MILESTONE",
    grade: p.grade === "major" ? "MAJOR" : "GENERAL",
    confidential: p.confidential === true,
    title: String(p.title ?? ""),
    occurredOn: dateOf(p.starts_on),
    periodRaw: p.period_raw ?? null,
    organizer: p.organizer ?? null,
  }
}

