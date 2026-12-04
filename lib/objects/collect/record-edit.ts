// 채택된 연혁을 고친다 — C3 의 고치기 제안 채택과, 채팅 카드의 「고치기 → 저장」(사람이 바로 고침)이 함께 쓴다.
// 맞춤 화면(연혁 화면) 코드는 건드리지 않는다. 표에 쓰는 쪽은 setActor 로 트리거에 알리고(human · ai),
// 소비기가 ObjectRevision(authorKind)으로 옮긴다(lib/objects/consumer.ts — 하루 한 번).
import { prisma } from "@/lib/db"
import type { Prisma, RecordKind } from "@/generated/prisma/client"
import { RECORD_KINDS } from "@/lib/schemas/company"
import { setActor } from "@/lib/objects/proposal-store"
import type { ProposalFields } from "@/lib/record-payload"

/** 연혁 한 줄에서 고칠 수 있는 칸 — 제목 · 날짜 · 주관 · 종류 */
export interface RecordEdit {
  title?: string
  occurredOn?: Date | null
  organizer?: string | null
  kind?: RecordKind
}

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** 연혁 → 제안 칸 모양(카드 · 비교에 쓴다) */
export function fieldsOfRecord(r: { kind: RecordKind; title: string; startsOn: Date | null; periodRaw: string | null; organizer: string | null; category: string | null; visibility: string }): ProposalFields {
  return {
    kind: r.kind,
    grade: r.category === "주요" ? "MAJOR" : "GENERAL",
    confidential: r.visibility === "INTERNAL",
    title: r.title,
    occurredOn: r.startsOn,
    periodRaw: r.periodRaw,
    organizer: r.organizer,
  }
}

/** 바뀌는 칸만 — 표에 쓸 값. 날짜를 바꾸면 화면이 보여 주는 기간 표기(periodRaw)도 새 날짜로 */
export function recordUpdateData(cur: ProposalFields, e: RecordEdit): Prisma.CompanyRecordUpdateInput {
  const out: Prisma.CompanyRecordUpdateInput = {}
  if (typeof e.title === "string" && e.title.trim() && e.title.trim() !== cur.title) out.title = e.title.trim().slice(0, 300)
  if (e.kind && RECORD_KINDS.includes(e.kind) && e.kind !== cur.kind) out.kind = e.kind
  if (e.organizer !== undefined && (e.organizer || null) !== cur.organizer) out.organizer = e.organizer?.trim().slice(0, 200) || null
  if (e.occurredOn !== undefined && (e.occurredOn?.getTime() ?? null) !== (cur.occurredOn?.getTime() ?? null)) {
    out.startsOn = e.occurredOn
    out.periodRaw = e.occurredOn ? ymd(e.occurredOn).replace(/-/g, ".") : null
  }
  return out
}

/** 한 트랜잭션에서 연혁을 고친다. 바뀐 칸이 없으면 쓰지 않는다 */
export async function editRecord(
  recordId: string,
  e: RecordEdit,
  actor: "human" | "ai",
  after?: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<{ ok: true; changed: string[] } | { error: string }> {
  const r = await prisma.companyRecord.findUnique({ where: { id: recordId } })
  if (!r) return { error: "연혁을 찾지 못했습니다" }
  const data = recordUpdateData(fieldsOfRecord(r), e)
  const changed = Object.keys(data)
  await prisma.$transaction(async (tx) => {
    await setActor(tx, actor)
    if (changed.length) await tx.companyRecord.update({ where: { id: recordId }, data })
    if (after) await after(tx)
  })
  return { ok: true, changed }
}
