// 옴니스 코어 제안 저장(P7) — Proposal · Evidence 행을 만들고 판단을 남긴다. 유형별 채택(연혁 한 줄 · 카드 반영)은
// 유형 모듈(lib/record-proposals.ts · lib/card-proposals.ts)이 하고, 통합 목록 · 판단은 lib/objects/proposals.ts 가 묶는다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §5
//
// 옛 표(RecordProposal · CardProposal)는 P7 부터 쓰지 않는다. PENDING 은 scripts/migrate-legacy-proposals.ts 가 옮기고(같은 id ·
// legacyRef), 이미 판단된 옛 행은 옛 표에 남아 정확도 계산에만 더해진다(유형 모듈의 legacyDecisions).
import { prisma } from "@/lib/db"
import { actingAsTestAccount } from "@/lib/test-accounts"
import type { Prisma } from "@/generated/prisma/client"
import { typeTokens } from "./access"
import { groupKeyOf, groupStats, type Decision, type GroupStats } from "./auto-apply"
import type { AutoApplyRule } from "./define"
import { evidenceVisibility, needsWidenOf, type EvidenceDraft } from "./evidence"
import { getObjectType } from "./index"
import { PROPOSE_TRIGGER } from "./records"
import { ACTOR_SETTING } from "../import-actor"
import { mergeVisibility, type AuthorKind, type ProposalOp } from "./records"

export type ProposalRow = Prisma.ProposalGetPayload<object>
type Db = Prisma.TransactionClient | typeof prisma

export interface NewProposal {
  typeKey: string
  op: ProposalOp
  /** update 의 대상 */
  objectId?: string | null
  title: string
  reason: string
  confidence?: number | null
  payload: Record<string, unknown>
  /** 없으면 payload 와 같다 */
  original?: Record<string, unknown>
  trigger: string
  triggerRef?: string | null
  /** 비면 만들지 않는다 — 근거 없는 제안은 없다 */
  evidence: EvidenceDraft[]
  /** 근거 밖에서 더 좁히는 토큰(AI 는 좁히기만 한다) */
  extraVisibility?: string[]
  /** 옛 표에서 옮길 때만 — 같은 id · legacyRef · 만든 때를 지킨다 */
  id?: string
  legacyRef?: string
  createdAt?: Date
  status?: string
}

const json = (v: unknown) => v as Prisma.InputJsonValue

/** 유형의 지금 버전(ObjectType.version). 없으면 objects:sync 를 먼저 돌려야 한다 */
export async function typeVersion(typeKey: string, db: Db = prisma): Promise<number> {
  const t = await db.objectType.findUnique({ where: { key: typeKey }, select: { version: true } })
  if (!t) throw new Error(`유형 「${typeKey}」 가 DB 에 없습니다 — pnpm run objects:sync -- --apply 를 먼저 돌리세요`)
  return t.version
}

/** 제안 한 건을 근거와 함께 만든다. 공개 범위는 근거를 합친 것, 유형보다 좁으면 needsWiden */
export async function createProposal(p: NewProposal, db: Db = prisma): Promise<ProposalRow> {
  if (p.evidence.length === 0) throw new Error("근거 없는 제안은 만들지 않는다")
  const def = getObjectType(p.typeKey)
  if (!def) throw new Error(`등록하지 않은 유형: ${p.typeKey}`)
  if (p.op === "update" && !p.objectId) throw new Error("update 제안에는 대상이 있어야 한다")
  const visibility = mergeVisibility(evidenceVisibility(p.evidence), p.extraVisibility ?? [])
  return db.proposal.create({
    data: {
      ...(p.id ? { id: p.id } : {}),
      ...(p.createdAt ? { createdAt: p.createdAt } : {}),
      typeKey: p.typeKey,
      op: p.op,
      objectId: p.objectId ?? null,
      status: p.status ?? "pending",
      payload: json(p.payload),
      original: json(p.original ?? p.payload),
      title: p.title.slice(0, 300),
      // 시험 계정(lib/test-accounts.ts)이 한 일에서 나온 제안 — 목록에서 알아보게
      reason: actingAsTestAccount() && !p.reason.startsWith("「시험」") ? `「시험」 ${p.reason}` : p.reason,
      confidence: p.confidence ?? null,
      schemaVersion: await typeVersion(p.typeKey, db),
      visibility,
      needsWiden: needsWidenOf(visibility, typeTokens(def)),
      autoGroup: def.autoApply ? groupKeyOf(def.autoApply, p.payload) : null,
      trigger: p.trigger,
      triggerRef: p.triggerRef ?? null,
      legacyRef: p.legacyRef ?? null,
      evidence: {
        create: p.evidence.map((e) => ({ ...e, typeKey: p.typeKey, objectId: p.op === "update" ? (p.objectId ?? null) : null })),
      },
    },
  })
}

/** 한 유형의 제안 하나 — 다른 유형의 id 면 null */
export const findProposal = (typeKey: string, id: string, db: Db = prisma) => db.proposal.findFirst({ where: { id, typeKey } })

/**
 * 판단을 남긴다. 채택이면 대상(objectId)과 최종 값(payload)을 함께 적고, 근거에도 대상을 잇는다.
 * 묶음 키는 최종 값으로 다시 잰다 — 사람이 종류를 고쳐 채택하면 고친 종류의 묶음에 들어간다(옛 연혁 계산과 같다).
 */
export async function markDecided(
  db: Db,
  p: { id: string; typeKey: string },
  d: { status: "accepted" | "rejected" | "auto_applied"; userId?: string | null; payload?: Record<string, unknown>; edited?: boolean; objectId?: string | null }
) {
  const rule = getObjectType(p.typeKey)?.autoApply
  await db.proposal.update({
    where: { id: p.id },
    data: {
      status: d.status,
      decidedById: d.status === "auto_applied" ? null : (d.userId ?? null),
      decidedAt: new Date(),
      ...(d.payload ? { payload: json(d.payload), ...(rule ? { autoGroup: groupKeyOf(rule, d.payload) } : {}) } : {}),
      ...(d.edited !== undefined ? { edited: d.edited } : {}),
      ...(d.objectId !== undefined ? { objectId: d.objectId } : {}),
    },
  })
  if (d.objectId) await db.evidence.updateMany({ where: { proposalId: p.id }, data: { objectId: d.objectId } })
}

/**
 * 이 트랜잭션에서 맞춤 표에 쓰는 쪽을 트리거에 알린다 — 옴니스 코어 제안 채택은 사람(human), 자동 반영은 ai.
 * 트리거(P4)가 ObjectChange.actorKind 로 남기고, 소비기가 값 이력(ObjectRevision.authorKind)으로 옮긴다.
 */
export async function setActor(tx: Prisma.TransactionClient, kind: Extract<AuthorKind, "human" | "ai">) {
  await tx.$queryRaw`SELECT set_config(${ACTOR_SETTING}, ${kind}, true)`
}

/** 한 유형의 판단(새 표) + 옛 표에 남은 판단 */
export async function loadDecisions(typeKey: string, legacy?: () => Promise<Decision[]>): Promise<Decision[]> {
  const rows = await prisma.proposal.findMany({
    // propose_object 로 올린 것은 빼고 센다 — 사람이 시켜 올린 제안으로 채팅 분류의 자동 반영이 켜지지 않게
    where: { typeKey, status: { in: ["accepted", "rejected", "auto_applied"] }, trigger: { not: PROPOSE_TRIGGER } },
    select: { autoGroup: true, status: true, edited: true, revertedAt: true, decidedAt: true },
  })
  const mine: Decision[] = rows.map((r) => ({ group: r.autoGroup ?? "", status: r.status as Decision["status"], edited: r.edited, revertedAt: r.revertedAt, decidedAt: r.decidedAt }))
  return legacy ? [...mine, ...(await legacy())] : mine
}

export async function loadGroupStats(typeKey: string, rule: AutoApplyRule, legacy?: () => Promise<Decision[]>): Promise<GroupStats[]> {
  return groupStats(await loadDecisions(typeKey, legacy), rule)
}

/** 옛 표에서 이미 옮긴 행 id — 옛 판단을 두 번 세지 않게 */
export async function migratedLegacyIds(kind: "record" | "card"): Promise<Set<string>> {
  const rows = await prisma.proposal.findMany({ where: { legacyRef: { startsWith: `${kind}:` } }, select: { legacyRef: true } })
  return new Set(rows.map((r) => r.legacyRef!.slice(kind.length + 1)))
}
