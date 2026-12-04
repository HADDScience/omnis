// propose_object(P10)의 본체 — 근거를 원문과 대조하고 제안 값(payload)을 만든다. 저장 · 자동 승인은 하지 않는다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §2-3 · §7-2. 시험: lib/objects/propose.test.ts
//
// - 근거는 부른 사람이 볼 수 있는 사람의 글만. 못 보는 글은 없는 글과 같은 말로 답한다 — 인용을 넣어 보며 남의 방 글을 떠보지 못하게.
// - AI 가 쓴 글(시스템 계정)은 근거가 아니다. 제가 쓴 글로 제 제안을 뒷받침하게 된다.
// - 새로 만들기만 받는다. 연혁의 기준은 옴니스라(작업지시자 결정) 있는 연혁을 바깥 값(NAS 엑셀 · 이식 행)으로 바꾸는 제안을 받지 않는다.
import { RECORD_KINDS } from "@/lib/schemas/company"
import { payloadOf, dateOf, type RecordPayload } from "@/lib/record-payload"
import { canSee, type Viewer } from "./access"
import { chatVisibility, messageEvidence, normalizeQuote, type EvidenceDraft } from "./evidence"
import { toLegacyOption } from "./index"

export const EVIDENCE_MAX = 5
export const QUOTE_MIN = 6

export interface SourceMessage {
  id: string
  content: string
  createdAt: Date
  /** 사람이 쓴, 지워지지 않은 보통 글 */
  usable: boolean
  room: { id: string; kind: string } | null
  author: string
  task: string | null
}

export type LoadMessages = (ids: string[]) => Promise<SourceMessage[]>

const NOT_FOUND = (id: string) => `근거 글을 찾지 못했습니다: ${id} — 볼 수 있는 사람의 글 ID 를 넣으세요`

/** 근거 전부를 원문과 대조한다. 하나라도 어긋나면 제안을 만들지 않는다 */
export async function checkEvidence(raw: unknown, viewer: Viewer, load: LoadMessages): Promise<{ drafts: EvidenceDraft[]; messages: SourceMessage[] } | { error: string }> {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "근거(evidence)가 하나 이상 있어야 합니다" }
  if (raw.length > EVIDENCE_MAX) return { error: `근거는 ${EVIDENCE_MAX}개까지입니다` }
  const items: { id: string; quote: string }[] = []
  for (const x of raw) {
    const e = (x ?? {}) as { sourceKind?: unknown; sourceId?: unknown; quote?: unknown }
    if (e.sourceKind !== "chat_message") return { error: "근거는 채팅 글(chat_message)만 받습니다" }
    const id = typeof e.sourceId === "string" ? e.sourceId.trim() : ""
    const quote = typeof e.quote === "string" ? e.quote : ""
    if (!id) return { error: "근거에 sourceId 가 없습니다" }
    if (normalizeQuote(quote).length < QUOTE_MIN) return { error: `인용(quote)은 ${QUOTE_MIN}자 이상이어야 합니다` }
    items.push({ id, quote })
  }
  const byId = new Map((await load([...new Set(items.map((i) => i.id))])).map((m) => [m.id, m]))
  const drafts: EvidenceDraft[] = []
  const used = new Map<string, SourceMessage>()
  for (const { id, quote } of items) {
    const m = byId.get(id)
    if (!m || !m.usable || !canSee(viewer, chatVisibility(m.room))) return { error: NOT_FOUND(id) }
    const d = messageEvidence(m, chatVisibility(m.room), quote)
    if (!d) return { error: `인용이 원문에 없습니다: 글 ${id} — 글자 그대로 옮기세요` }
    drafts.push(d)
    used.set(id, m)
  }
  return { drafts, messages: [...used.values()] }
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")
const unknownKey = (entries: [string, unknown][], allowed: readonly string[]) => entries.find(([k]) => !allowed.includes(k))?.[0]

const RECORD_KEYS = ["title", "kind", "grade", "starts_on", "organizer", "period_raw", "confidential"] as const

export function recordPayload(entries: [string, unknown][]): { payload: RecordPayload } | { error: string } {
  const bad = unknownKey(entries, RECORD_KEYS)
  if (bad) return { error: `「${bad}」 는 제안에 쓸 수 없는 칸입니다 — ${RECORD_KEYS.join(", ")}` }
  const v = Object.fromEntries(entries)
  const title = text(v.title)
  if (!title || title.length > 300) return { error: "title 은 1~300자입니다" }
  const kind = RECORD_KINDS.find((k) => k === (toLegacyOption("record_kind", text(v.kind)) ?? text(v.kind)))
  if (!kind) return { error: "kind 는 describe_type record 의 선택지 중 하나입니다" }
  const grade = text(v.grade) || "general"
  if (grade !== "major" && grade !== "general") return { error: "grade 는 major · general 중 하나입니다" }
  const occurredOn = dateOf(text(v.starts_on))
  if (text(v.starts_on) && (!occurredOn || Number.isNaN(occurredOn.getTime()) || occurredOn.toISOString().slice(0, 10) !== text(v.starts_on))) return { error: "starts_on 은 YYYY-MM-DD 입니다" }
  const c = v.confidential
  if (c !== undefined && ![true, false, "true", "false"].includes(c as never)) return { error: "confidential 은 true · false 입니다" }
  return {
    payload: payloadOf({
      title,
      kind,
      grade: grade === "major" ? "MAJOR" : "GENERAL",
      confidential: c === true || c === "true",
      occurredOn,
      periodRaw: text(v.period_raw).slice(0, 100) || null,
      organizer: text(v.organizer).slice(0, 200) || null,
    }),
  }
}

const CARD_KEYS = ["title", "category", "content"] as const

export function cardInput(entries: [string, unknown][]): { title: string; category: string; body: string } | { error: string } {
  const bad = unknownKey(entries, CARD_KEYS)
  if (bad) return { error: `「${bad}」 는 제안에 쓸 수 없는 칸입니다 — ${CARD_KEYS.join(", ")}` }
  const v = Object.fromEntries(entries)
  const title = text(v.title)
  const category = text(v.category)
  const body = text(v.content)
  if (!title || title.length > 300) return { error: "title 은 1~300자입니다" }
  if (!category || !body) return { error: "새 카드 제안에는 category(분류 이름)와 content(본문)가 필요합니다" }
  return { title, category, body }
}
