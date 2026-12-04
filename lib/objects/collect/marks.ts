// 옴니스 코어 C3 — 채팅 글 옆 점 · 카드 · 말이 바뀐 줄의 데이터, 그리고 카드 단추의 결과를 남기는 곳.
// 시안: 2026-12-04 「채팅 속 옴니스가 이해했어요」(브랜치 feat/collect-ui-mock d5d3cc3).
//
// 누가 보나: 그 글을 볼 수 있고(방 권한) 그 제안 · 연혁을 볼 수 있는(공개 범위 토큰) 사람에게만. 둘 중 하나라도 아니면 점도 없다.
// 단추 결과(시안 「단추를 누른 결과가 남을 곳」 표):
//   맞아요    → 「사람이 맞다고 함」 기록(누가 · 언제). 대기 제안이면 채택(주요 · 대외비 · 범위 넓힘이 필요한 것은 기록만, 제안 화면에서 채택)
//   고치기    → 고친 칸의 옛 값 · 새 값 기록. 대기 제안이면 고쳐서 채택(위와 같은 예외는 제안 값만 고친다), 채택된 연혁이면 연혁을 고친다(ObjectRevision human)
//   아니에요  → 대기 제안이면 거절(까닭 「채팅에서 아니라고 함」), 그 글의 점을 지운다. 채택된 연혁은 지우지 않고 점만 지운다
//   되돌리기  → 관계 판정을 「고침 아님」으로: 옛 제안을 대기로 살리고, 새 제안은 따로 남긴다
//   안 누름   → 아무것도 남기지 않는다(맞다고 세지 않는다)
// 기록은 ActivityLog(entity COLLECT, action collect.answer, entityId 글 id) — 정답 표 · 자동 승인 실적의 재료. 글쓴이 본인의 답인지(byAuthor)도 남긴다.
import { prisma } from "@/lib/db"
import { writeActivity } from "@/lib/api"
import { roomAccess } from "@/lib/chat-rooms"
import { RECORD_KIND_LABEL } from "@/lib/schemas/company"
import { dateOf, fieldsOf, payloadOf, type ProposalFields } from "@/lib/record-payload"
import { acceptRecordProposal, rejectRecordProposal, type ProposalEdits } from "@/lib/record-proposals"
import { canSee, canSeeRow, type Viewer } from "../access"
import { recordType } from "../types/record"
import { viewerForUser } from "../viewer"
import { collectRunId } from "./ids"
import { editRecord, fieldsOfRecord } from "./record-edit"

/**
 * 점 · 카드를 보일까 — OMNIS_COLLECT_MARKS = off(기본) | on. 글마다 처리 스위치(OMNIS_COLLECT)와 따로 둔다:
 * 점은 제안 · 연혁의 근거를 읽어 그리므로 처리 방식과 상관없고, e2e 는 처리를 켜지 않고 화면만 켜서 돈다.
 */
export function marksOn(v: string | undefined = process.env.OMNIS_COLLECT_MARKS): boolean {
  return (v ?? "").trim().toLowerCase() === "on"
}

export const COLLECT_ENTITY = "COLLECT"
export const COLLECT_ANSWER_ACTION = "collect.answer"
/** 실행 기록 줄이 이만큼 지나도 끝나지 않았으면 「읽는 중」을 내린다(새벽 분류가 받는다) */
const READING_MS = 2 * 60_000
const MAX_IDS = 200

export interface MarkField {
  key: "title" | "date" | "organizer"
  label: string
  value: string
}

export interface CollectMark {
  status: "reading" | "applied"
  target?: { kind: "proposal" | "record"; id: string }
  /** 「연혁 · 대기」 처럼 — 카드 머리 */
  kind?: string
  title?: string
  fields?: MarkField[]
  /** 이 글 때문에 앞 제안이 바뀌었을 때만 */
  change?: { from: string; to: string }
}

export interface MarksOut {
  on: boolean
  marks: Record<string, CollectMark>
}

const md = (d: Date | null) => (d ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : null)
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "")

function fieldsView(f: ProposalFields): MarkField[] {
  return [
    { key: "title", label: "제목", value: f.title },
    { key: "date", label: "날짜", value: ymd(f.occurredOn) || f.periodRaw || "" },
    { key: "organizer", label: "주관", value: f.organizer ?? "" },
  ]
}

/** 옛 제안 → 새 제안에서 바뀐 첫 칸(날짜 · 주관 · 제목 순) */
export function changeOf(prev: ProposalFields, next: ProposalFields): { from: string; to: string } | null {
  const pd = md(prev.occurredOn) ?? prev.periodRaw
  const nd = md(next.occurredOn) ?? next.periodRaw
  if (pd && nd && pd !== nd) return { from: pd, to: nd }
  if (prev.organizer && next.organizer && prev.organizer !== next.organizer) return { from: prev.organizer, to: next.organizer }
  if (prev.title !== next.title) return { from: prev.title, to: next.title }
  return null
}

type EvRow = {
  sourceId: string
  objectId: string | null
  visibility: string[]
  capturedAt: Date
  proposal: {
    id: string
    op: string
    status: string
    objectId: string | null
    payload: unknown
    visibility: string[]
    triggerRef: string | null
    supersedes: { id: string; status: string; payload: unknown }[]
  } | null
}

/** 한 글의 대상 — 대기 제안이 먼저, 없으면 연혁(채택한 제안 · 근거만 더한 것). 거절 · 대체된 제안은 대상이 아니다 */
function targetOf(rows: EvRow[]): { kind: "proposal" | "record"; id: string; row: EvRow } | null {
  const sorted = [...rows].sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime())
  const pending = sorted.find((r) => r.proposal?.status === "pending")
  if (pending) return { kind: "proposal", id: pending.proposal!.id, row: pending }
  const rec = sorted.find((r) => (r.proposal ? ["accepted", "auto_applied"].includes(r.proposal.status) && r.proposal.objectId : r.objectId))
  if (rec) return { kind: "record", id: (rec.proposal?.objectId ?? rec.objectId)!, row: rec }
  return null
}

/**
 * 방 하나의 글들 → 점 · 카드. OMNIS_COLLECT_MARKS 가 on 이 아니면 on:false(화면은 더 묻지 않는다).
 * 방을 볼 수 없으면 빈 결과. 글마다 제안 · 연혁의 공개 범위를 다시 본다.
 */
export async function loadMarks(userId: string, roomId: string, messageIds: readonly string[], opts: { now?: Date; viewer?: Viewer } = {}): Promise<MarksOut> {
  if (!marksOn()) return { on: false, marks: {} }
  if ((await roomAccess(roomId, userId)) !== "ok") return { on: true, marks: {} }
  const now = opts.now ?? new Date()
  const msgs = await prisma.chatMessage.findMany({ where: { id: { in: [...messageIds].slice(0, MAX_IDS) }, roomId, deletedAt: null }, select: { id: true } })
  const ids = msgs.map((m) => m.id)
  if (ids.length === 0) return { on: true, marks: {} }
  const [viewer, runs, evs, hidden] = await Promise.all([
    opts.viewer ?? viewerForUser(userId),
    prisma.activityLog.findMany({ where: { id: { in: ids.map(collectRunId) } }, select: { id: true, createdAt: true, metadata: true } }),
    prisma.evidence.findMany({
      where: { sourceKind: "chat_message", sourceId: { in: ids }, goneAt: null },
      select: {
        sourceId: true,
        objectId: true,
        visibility: true,
        capturedAt: true,
        proposal: {
          select: {
            id: true,
            op: true,
            status: true,
            objectId: true,
            payload: true,
            visibility: true,
            triggerRef: true,
            supersedes: { select: { id: true, status: true, payload: true } },
          },
        },
      },
    }),
    prisma.activityLog.findMany({ where: { entity: COLLECT_ENTITY, action: COLLECT_ANSWER_ACTION, entityId: { in: ids } }, select: { entityId: true, metadata: true } }),
  ])
  const gone = new Set(hidden.filter((h) => (h.metadata as { answer?: string } | null)?.answer === "reject").map((h) => h.entityId!))
  const byMsg = new Map<string, EvRow[]>()
  for (const e of evs as EvRow[]) byMsg.set(e.sourceId, [...(byMsg.get(e.sourceId) ?? []), e])

  const recordIds = [...new Set([...byMsg.values()].map(targetOf).filter((t) => t?.kind === "record").map((t) => t!.id))]
  const records = new Map(
    (recordIds.length ? await prisma.companyRecord.findMany({ where: { id: { in: recordIds } } }) : []).map((r) => [r.id, r])
  )

  const marks: Record<string, CollectMark> = {}
  for (const id of ids) {
    if (gone.has(id)) continue
    const t = targetOf(byMsg.get(id) ?? [])
    if (t?.kind === "proposal") {
      const p = t.row.proposal!
      if (!canSee(viewer, p.visibility)) continue
      const f = fieldsOf(p.payload)
      const mark: CollectMark = { status: "applied", target: { kind: "proposal", id: p.id }, kind: `${RECORD_KIND_LABEL[f.kind]} · ${p.op === "update" ? "고치기 제안" : "제안"}`, title: f.title, fields: fieldsView(f) }
      // 이 글이 앞 제안을 갈아 끼웠다(C3 고침) — 그 글에만 바뀐 줄
      const prev = p.triggerRef === `classify:${collectRunId(id)}` ? p.supersedes.find((s) => s.status === "superseded") : undefined
      const ch = prev ? changeOf(fieldsOf(prev.payload), f) : null
      if (ch) mark.change = ch
      marks[id] = mark
      continue
    }
    if (t?.kind === "record") {
      const r = records.get(t.id)
      if (!r || !canSee(viewer, t.row.proposal?.visibility ?? t.row.visibility) || !canSeeRow(viewer, recordType, r as unknown as Record<string, unknown>)) continue
      const f = fieldsOfRecord(r)
      marks[id] = { status: "applied", target: { kind: "record", id: r.id }, kind: `${RECORD_KIND_LABEL[f.kind]} · 연혁`, title: f.title, fields: fieldsView(f) }
      continue
    }
    const run = runs.find((x) => x.id === collectRunId(id))
    const done = run && Array.isArray((run.metadata as { seen?: unknown } | null)?.seen)
    if (run && !done && now.getTime() - run.createdAt.getTime() < READING_MS) marks[id] = { status: "reading" }
  }
  return { on: true, marks }
}

// ─── 단추 ───────────────────────────────────────────────

export type Answer = { kind: "confirm" } | { kind: "fix"; fields: { key: string; value: string }[] } | { kind: "reject" } | { kind: "undo" }

/** 카드에서 받은 날짜 — 2026-12-10 · 2026.12.10 · 12/10(올해) */
export function parseCardDate(v: string, now = new Date()): Date | null | undefined {
  const s = v.trim()
  if (!s) return null
  let m = /^(\d{4})[-./]\s?(\d{1,2})[-./]\s?(\d{1,2})\.?$/.exec(s)
  if (m) return dateOf(`${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`) ?? undefined
  m = /^(\d{1,2})\s?[/.월]\s?(\d{1,2})일?$/.exec(s)
  if (m) return dateOf(`${now.getUTCFullYear()}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`) ?? undefined
  return undefined
}

/** 카드의 칸 → 고친 값. 바뀌지 않은 칸 · 읽을 수 없는 날짜는 넣지 않는다 */
export function editsFrom(cur: ProposalFields, fields: { key: string; value: string }[], now = new Date()): ProposalEdits {
  const e: ProposalEdits = {}
  for (const f of fields) {
    const v = f.value.trim()
    if (f.key === "title" && v && v !== cur.title) e.title = v
    if (f.key === "organizer" && v !== (cur.organizer ?? "")) e.organizer = v || null
    if (f.key === "date") {
      const d = parseCardDate(v, now)
      if (d !== undefined && (d?.getTime() ?? null) !== (cur.occurredOn?.getTime() ?? null)) e.occurredOn = d ? d.toISOString().slice(0, 10) : null
    }
  }
  return e
}

/** 카드에서 바로 채택해도 되나 — 주요 · 대외비 · 범위 넓힘이 필요한 것은 제안 화면에서만(시안 정해 주실 것 3) */
const cardAcceptable = (f: ProposalFields, needsWiden: boolean) => f.grade !== "MAJOR" && !f.confidential && !needsWiden

export type AnswerOut = { ok: true; text: string } | { ok: false; status: number; error: string }

export async function answerMark(userId: string, messageId: string, answer: Answer): Promise<AnswerOut> {
  if (!marksOn()) return { ok: false, status: 404, error: "꺼져 있습니다" }
  const msg = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { id: true, roomId: true, authorId: true, deletedAt: true } })
  if (!msg || msg.deletedAt) return { ok: false, status: 404, error: "글을 찾지 못했습니다" }
  // 같은 규칙으로 다시 계산한다 — 볼 수 없는 제안 · 연혁에는 답할 수 없다
  const mark = (await loadMarks(userId, msg.roomId, [messageId])).marks[messageId]
  if (!mark?.target) return { ok: false, status: 404, error: "옴니스가 이해한 내용이 없습니다" }
  const t = mark.target
  const log = (meta: Record<string, unknown>, title: string) =>
    writeActivity({
      userId,
      action: COLLECT_ANSWER_ACTION,
      entity: COLLECT_ENTITY,
      entityId: messageId,
      title,
      metadata: JSON.parse(JSON.stringify({ answer: answer.kind, target: t, byAuthor: userId === msg.authorId, ...meta })),
    })

  if (t.kind === "proposal") {
    const p = await prisma.proposal.findUnique({ where: { id: t.id }, select: { id: true, status: true, payload: true, needsWiden: true, supersedes: { select: { id: true, status: true } } } })
    if (!p) return { ok: false, status: 404, error: "제안을 찾지 못했습니다" }
    const f = fieldsOf(p.payload)
    if (answer.kind === "undo") {
      const prev = p.supersedes.find((s) => s.status === "superseded")
      if (!mark.change || !prev) return { ok: false, status: 409, error: "되돌릴 것이 없습니다" }
      await prisma.proposal.updateMany({ where: { id: prev.id, status: "superseded", supersededById: p.id }, data: { status: "pending", supersededById: null } })
      await log({ relation: { from: "fix", to: "new" }, restored: prev.id, change: mark.change }, `채팅 되돌리기: 「${f.title}」 고침 아님`)
      return { ok: true, text: "되돌렸습니다" }
    }
    if (p.status !== "pending") return { ok: false, status: 409, error: "이미 판단한 제안입니다" }
    if (answer.kind === "reject") {
      const r = await rejectRecordProposal(p.id, userId)
      if ("error" in r) return { ok: false, status: 409, error: r.error }
      await log({ reason: "채팅에서 아니라고 함" }, `채팅 아니에요: ${f.title}`)
      return { ok: true, text: "제외했습니다" }
    }
    const edits = answer.kind === "fix" ? editsFrom(f, answer.fields) : {}
    const changed = Object.keys(edits)
    const before = Object.fromEntries(changed.map((k) => [k, k === "occurredOn" ? ymd(f.occurredOn) || null : (f as unknown as Record<string, unknown>)[k]]))
    if (cardAcceptable(f, p.needsWiden)) {
      const r = await acceptRecordProposal(p.id, { userId, edits })
      if ("error" in r) return { ok: false, status: 409, error: r.error }
      await log({ accepted: true, before, after: edits }, `채팅 ${answer.kind === "fix" ? "고치기" : "맞아요"}: ${f.title}`)
      return { ok: true, text: changed.length ? "고쳐서 연혁에 넣었습니다" : "연혁에 넣었습니다" }
    }
    // 제안 화면에서 채택할 것 — 값만 고쳐 둔다(원안은 original 에 남는다)
    if (changed.length) {
      const { applyEdits } = await import("@/lib/record-proposals")
      await prisma.proposal.update({ where: { id: p.id }, data: { payload: payloadOf(applyEdits(f, edits)) as object } })
    }
    await log({ accepted: false, before, after: edits }, `채팅 ${answer.kind === "fix" ? "고치기" : "맞아요"}(제안 화면에서 채택): ${f.title}`)
    return { ok: true, text: "제안 화면에서 채택해 주세요" }
  }

  // 연혁
  if (answer.kind === "undo") return { ok: false, status: 409, error: "되돌릴 것이 없습니다" }
  const rec = await prisma.companyRecord.findUnique({ where: { id: t.id } })
  if (!rec) return { ok: false, status: 404, error: "연혁을 찾지 못했습니다" }
  const f = fieldsOfRecord(rec)
  if (answer.kind === "confirm") {
    await log({}, `채팅 맞아요: ${f.title}`)
    return { ok: true, text: "고맙습니다" }
  }
  if (answer.kind === "reject") {
    await log({ reason: "채팅에서 아니라고 함" }, `채팅 아니에요(연혁은 그대로): ${f.title}`)
    return { ok: true, text: "이 글의 표시를 지웠습니다" }
  }
  const edits = editsFrom(f, answer.fields)
  const r = await editRecord(rec.id, { title: edits.title, organizer: edits.organizer, occurredOn: edits.occurredOn === undefined ? undefined : dateOf(edits.occurredOn) }, "human")
  if ("error" in r) return { ok: false, status: 404, error: r.error }
  const before = Object.fromEntries(Object.keys(edits).map((k) => [k, k === "occurredOn" ? ymd(f.occurredOn) || null : (f as unknown as Record<string, unknown>)[k]]))
  await log({ before, after: edits, changed: r.changed }, `채팅 고치기(연혁): ${f.title}`)
  return { ok: true, text: r.changed.length ? "연혁을 고쳤습니다" : "바뀐 것이 없습니다" }
}
