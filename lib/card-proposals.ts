// 지식 카드 갱신 제안 — AI 가 올리고, 사람이 수락·거절하고, 수락이 꾸준하면 자동으로 넘어간다.
//
// 왜 이런 구조인가. 카드를 사람이 직접 쓰는 방식으로는 한 번도 채워지지 않았다
// (프로덕션 카드 0장 · 조회 0 · 만들어진 카드는 「배포 검증용」 하나뿐).
// 그래서 AI 가 업무에서 생긴 변화를 제안으로 올린다. 다만 지식은 RAG 에 실려 오래 남으므로
// 처음부터 자동으로 쓰게 두지 않는다 — 사람이 수락한 기록이 쌓이면 그때 자동으로 넘긴다.
//
// 배경·설계: mydocs/plans/2026-09-10-ai-maintained-cards.md
// 옴니스 코어 P7(mydocs/plans/2026-11-27-ontology-phase1.md §5): 제안은 Proposal(typeKey card) + Evidence 에 남는다.
// 통합 목록 · 판단은 lib/objects/proposals.ts(화면 /proposals · 도구 list_proposals · decide_proposal)가 이 모듈을 부른다.
import { flag } from "@/lib/flags"
import { prisma } from "@/lib/db"
import { NOT_FORWARDED_WHERE, PUBLIC_MESSAGE_WHERE } from "@/lib/chat-rooms"
import type { Prisma } from "@/generated/prisma/client"
import { cardType } from "@/lib/objects/types/card"
import type { AutoApplyRule } from "@/lib/objects/define"
import type { Decision as CoreDecision } from "@/lib/objects/auto-apply"
import { chatVisibility, messageEvidence, wholeSourceEvidence, type EvidenceDraft } from "@/lib/objects/evidence"
import { createProposal, findProposal, loadGroupStats, markDecided, migratedLegacyIds, setActor } from "@/lib/objects/proposal-store"
import { detectKnowledge, draftCardUpdate, type KnowledgeTopic } from "@/lib/ai"
import { retrieveHybrid, syncEmbeddingsSafe, sectionToText } from "@/lib/embeddings"
import { migrateContent } from "@/lib/omnis-types"
import { initCardFile, saveAndCommit } from "@/lib/omnis-git"
import { writeActivity } from "@/lib/api"

// ─── 자동 적용 기준 ─────────────────────────────────────────────
//
// 사람이 판단한 것만 센다. 자동 적용된 것은 세지 않는다 — 그것까지 성공으로 세면
// 한번 켜진 자동 모드가 스스로를 정당화해 영영 꺼지지 않는다.
// 다만 자동 적용된 것을 사람이 되돌리면 거절로 센다. 그래야 틀리기 시작했을 때 스스로 꺼진다.

// 기준의 정본은 유형 정의(lib/objects/types/card.ts autoApply)다. env 가 있으면 그 값이 이긴다(옛 운영 조정 방법).
const BASE = cardType.autoApply!
/** 이만큼 판단이 쌓이기 전에는 자동으로 넘기지 않는다 */
export const AUTO_APPLY_MIN_DECIDED = Number(process.env.CARD_AUTO_MIN_DECIDED ?? BASE.minDecided)
/** 최근 이만큼만 보고 센다. 옛날에 잘했다고 지금도 잘하는 것은 아니다 */
export const AUTO_APPLY_WINDOW = Number(process.env.CARD_AUTO_WINDOW ?? BASE.window)
/** 이 수락률을 넘으면 자동으로 적용한다 */
export const AUTO_APPLY_MIN_RATE = Number(process.env.CARD_AUTO_MIN_RATE ?? BASE.minRate)
export const CARD_RULE: AutoApplyRule = { ...BASE, minDecided: AUTO_APPLY_MIN_DECIDED, window: AUTO_APPLY_WINDOW, minRate: AUTO_APPLY_MIN_RATE }

export interface AcceptanceStats {
  /** 사람이 판단한 건수 (수락 + 거절 + 되돌림) */
  decided: number
  accepted: number
  rejected: number
  /** 0~1. 판단이 없으면 null */
  rate: number | null
  /** 지금 자동 적용 상태인가 */
  auto: boolean
  /** 자동으로 넘어가려면 몇 건이 더 필요한가 */
  needMore: number
  pending: number
  autoApplied: number
  thresholds: { minDecided: number; window: number; minRate: number }
}

/**
 * 최근 판단으로 수락률을 센다.
 *
 * 되돌린 자동 적용(`revertedAt != null`)은 거절로 센다.
 * 손대지 않은 자동 적용은 표본에 넣지 않는다.
 */
export async function acceptanceStats(): Promise<AcceptanceStats> {
  const [stats, pending, autoApplied] = await Promise.all([
    loadGroupStats("card", CARD_RULE, legacyDecisions),
    prisma.proposal.count({ where: { typeKey: "card", status: "pending" } }),
    prisma.proposal.count({ where: { typeKey: "card", status: "auto_applied" } }),
  ])
  const s = stats.find((x) => x.group === "")!
  return {
    decided: s.decided,
    accepted: s.matched,
    rejected: s.decided - s.matched,
    rate: s.rate,
    auto: s.auto,
    needMore: s.needMore,
    pending,
    autoApplied,
    thresholds: { minDecided: AUTO_APPLY_MIN_DECIDED, window: AUTO_APPLY_WINDOW, minRate: AUTO_APPLY_MIN_RATE },
  }
}

/** 옛 표에 남은 판단(옮기지 않은 것) — 수락률에 더한다 */
async function legacyDecisions(): Promise<CoreDecision[]> {
  const [rows, moved] = await Promise.all([
    prisma.cardProposal.findMany({
      where: { status: { in: ["ACCEPTED", "REJECTED", "AUTO_APPLIED"] } },
      select: { id: true, status: true, revertedAt: true, decidedAt: true },
    }),
    migratedLegacyIds("card"),
  ])
  return rows
    .filter((r) => !moved.has(r.id))
    .map((r) => ({ group: "", status: r.status.toLowerCase() as CoreDecision["status"], edited: false, revertedAt: r.revertedAt, decidedAt: r.decidedAt }))
}

/** 지금 제안을 사람 확인 없이 반영해도 되나 */
export async function shouldAutoApply(): Promise<boolean> {
  const mode = await flag("CARD_AUTO_APPLY")
  if (mode === "off") return false
  if (mode === "on") return true
  return (await acceptanceStats()).auto
}

// ─── 제안 만들기 ───────────────────────────────────────────────

export interface SourceRef {
  kind: "task" | "message"
  id: string
  label: string
  /** 이 근거의 가장 늦은 날짜 (YYYY-MM-DD). 카드가 어디까지의 자료를 반영했는지 가린다 */
  at?: string
}

/** 근거 묶음에서 가장 늦은 날짜. 날짜가 없는 옛 근거뿐이면 null */
export function latestEvidenceAt(refs: unknown): string | null {
  if (!Array.isArray(refs)) return null
  const dates = refs.map((r) => (r && typeof r === "object" && typeof (r as SourceRef).at === "string" ? (r as SourceRef).at! : null))
  return dates.filter((d): d is string => !!d).sort().at(-1) ?? null
}

/** 근거를 합친다 — 카드를 고쳐도 이전 근거는 남는다. 같은 id 면 새 것이 이긴다 */
export function mergeSourceRefs(prev: unknown, next: SourceRef[]): SourceRef[] {
  const out = new Map<string, SourceRef>()
  if (Array.isArray(prev)) for (const r of prev as SourceRef[]) if (r?.id) out.set(`${r.kind}:${r.id}`, r)
  for (const r of next) out.set(`${r.kind}:${r.id}`, r)
  return [...out.values()]
}

const MAX_PENDING = Number(process.env.CARD_MAX_PENDING ?? 30)

/**
 * 업무 하나가 끝났을 때 그 대화에서 지식을 뽑아 제안을 만든다.
 *
 * 실패는 삼킨다 — 카드 제안 때문에 업무 완료가 막히면 안 된다. 호출부는 `void` 로 부른다.
 * 트리거: 업무가 DONE 이 되는 두 곳 (알림 confirm_done · 업무 PATCH).
 */
export async function proposeFromTask(
  taskId: string,
  opts: { trigger?: string; userId?: string } = {}
): Promise<{ created: number; skipped?: string }> {
  const trigger = opts.trigger ?? "task_done"

  // 쌓인 제안이 너무 많으면 멈춘다. 아무도 안 보는 목록을 더 늘려 봐야 소용없다.
  const pending = await prisma.proposal.count({ where: { typeKey: "card", status: "pending" } })
  if (pending >= MAX_PENDING) return { created: 0, skipped: `미처리 제안 ${pending}건` }

  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      name: true,
      messages: {
        // 지식 카드는 전원이 본다 — 참여자 전용 방의 글을 근거로 쓰지 않는다
        where: { ...PUBLIC_MESSAGE_WHERE, ...NOT_FORWARDED_WHERE },
        select: { id: true, content: true, createdAt: true, author: { select: { name: true } }, room: { select: { id: true, kind: true } } },
        orderBy: { createdAt: "asc" },
        take: 200,
      },
    },
  })
  if (!task || task.messages.length === 0) return { created: 0, skipped: "대화 없음" }

  // 이미 이 업무로 제안을 만들었으면 다시 만들지 않는다 (업무는 여러 번 DONE 이 될 수 있다)
  const [already, legacy] = await Promise.all([
    prisma.proposal.count({ where: { typeKey: "card", triggerRef: `task:${taskId}` } }),
    prisma.cardProposal.count({ where: { triggerTaskId: taskId } }),
  ])
  if (already + legacy > 0) return { created: 0, skipped: "이미 처리한 업무" }

  const messages = task.messages.map((m) => ({ author: m.author?.name ?? "?", content: m.content }))
  const topics = await detectKnowledge(task.name, messages, opts.userId)
  if (topics.length === 0) return { created: 0, skipped: "남길 지식 없음" }

  const evidence = task.messages
    .map((m) => `[${m.createdAt.toISOString().slice(0, 10)}] ${m.author?.name ?? "?"}: ${m.content}`)
    .join("\n")
  const lastAt = task.messages.at(-1)!.createdAt.toISOString().slice(0, 10)
  const sourceRefs: SourceRef[] = [{ kind: "task", id: task.id, label: task.name, at: lastAt }]

  let created = 0
  for (const topic of topics) {
    const ok = await proposeOne(topic, evidence, sourceRefs, { trigger, triggerTaskId: task.id, userId: opts.userId, messages: task.messages })
    if (ok) created++
  }
  return { created }
}

/** 주제 하나를 제안으로 만든다. 자동 적용 상태면 바로 반영한다 */
export async function proposeOne(
  topic: KnowledgeTopic,
  evidence: string,
  sourceRefs: SourceRef[],
  opts: { trigger: string; triggerTaskId?: string; userId?: string; messages?: { id: string; content: string; room?: { id: string; kind: string } | null }[] }
): Promise<boolean> {
  if (sourceRefs.length === 0) return false // 근거 없이는 만들지 않는다

  // 엄격 모드 — 분류가 DB 에 없으면 만들지 않는다. 엉뚱한 분류에 넣느니 버린다.
  const category = await prisma.omnisCategory.findUnique({ where: { name: topic.category }, select: { id: true } })
  if (!category) {
    console.warn("[card-proposals] 분류가 DB 에 없어 버림", { category: topic.category, title: topic.title })
    return false
  }

  let target = await findTargetCard(topic)
  const evidenceAt = latestEvidenceAt(sourceRefs)
  const existing = target
    ? {
        title: target.title,
        body: migrateContent(target.content)
          .sections.map((s) => `### ${s.title}\n${sectionToText(s)}`)
          .join("\n\n"),
        humanEdited: target.humanEdited,
        evidenceUntil: latestEvidenceAt(target.sourceRefs),
      }
    : null

  let draft = await draftCardUpdate(topic, existing, evidence, opts.userId, evidenceAt)
  // 비슷해 보여도 다른 주제면 그 카드를 덮지 않고 새 카드로 간다.
  // 실측(2026-10-02): 주제가 다른 제안 12건이 한 카드를 차례로 덮어써 앞의 내용이 사라졌다.
  if (draft && target && draft.sameTopic === false) {
    target = null
    draft = await draftCardUpdate(topic, null, evidence, opts.userId, evidenceAt)
  }
  if (!draft) return false

  const content = {
    sections: draft.sections.map((s) => ({ id: crypto.randomUUID(), type: "text", title: s.title, body: s.body })),
  }

  // 근거 — 업무 전체 + 모델이 옮긴 구절을 서버가 그 업무 대화에서 찾은 것(못 찾은 구절은 버린다)
  const evidenceRows: EvidenceDraft[] = sourceRefs.map((r) => wholeSourceEvidence(r.kind === "task" ? "task" : "chat_message", r.id, ["internal"]))
  for (const q of draft.quotes ?? []) {
    for (const m of opts.messages ?? []) {
      const d = messageEvidence(m, chatVisibility(m.room), q)
      if (d && !evidenceRows.some((e) => e.sourceId === d.sourceId && e.spanStart === d.spanStart)) {
        evidenceRows.push(d)
        break
      }
    }
  }

  const proposal = await createProposal({
    typeKey: "card",
    op: target ? "update" : "create",
    objectId: target?.id ?? null,
    title: draft.title,
    reason: draft.reason,
    payload: { title: draft.title, category: target ? null : category.id, content, source_refs: sourceRefs },
    trigger: opts.trigger,
    triggerRef: opts.triggerTaskId ? `task:${opts.triggerTaskId}` : null,
    evidence: evidenceRows,
  })

  // 같은 카드에 이전 제안이 떠 있으면 밀어낸다 — 사람이 낡은 것을 수락하지 않게.
  if (target) {
    await prisma.proposal.updateMany({
      where: { typeKey: "card", objectId: target.id, status: "pending", id: { not: proposal.id } },
      data: { status: "superseded", supersededById: proposal.id },
    })
  }

  if (!proposal.needsWiden && (await shouldAutoApply())) {
    await applyProposal(proposal.id, { userId: opts.userId, auto: true })
  }
  return true
}

/** 주제에 붙을 카드를 찾는다. 비슷한 카드가 없으면 null (새 카드 제안) */
async function findTargetCard(topic: KnowledgeTopic) {
  const { chunks } = await retrieveHybrid(`${topic.title} ${topic.summary}`, {
    limit: 5,
    sources: ["OMNIS_CARD"],
  })
  const best = chunks.find((c) => c.similarity >= 0.55)
  if (!best) return null

  const card = await prisma.omnisCard.findUnique({
    where: { id: best.sourceId },
    select: {
      id: true, title: true, content: true, sourceRefs: true,
      category: { select: { name: true } },
      versions: { select: { authorKind: true } },
    },
  })
  // 분류로 거르지 않는다 — 같은 사안이 다른 분류로 뽑히는 일이 있다(실측 2026-10-02: 상표명 변경이
  // 「지식재산권」, 그 최종 결정이 「제품·기술」로 갈라져 옛 결정 카드가 따로 남았다). 같은 주제인지는 초안 단계가 판단한다.
  if (!card) return null
  return { ...card, humanEdited: card.versions.some((v) => v.authorKind === "HUMAN") }
}

// ─── 판단 ───────────────────────────────────────────────────────

/** Proposal.payload — 카드 칸 키(title · category) + 제안에만 있는 칸(content · source_refs) */
export interface CardPayload {
  title: string
  /** 새 카드면 넣을 분류(OmnisCategory.id). 고치기 제안이면 null */
  category: string | null
  content: { sections?: { id?: string; type?: string; title?: string; body?: string }[] }
  source_refs: SourceRef[]
}

export const cardPayloadOf = (raw: unknown) => (raw ?? {}) as CardPayload

/** 제안을 카드에 반영한다. `auto` 면 사람 판단 없이 반영한 것으로 기록한다 */
export async function applyProposal(
  proposalId: string,
  opts: { userId?: string; auto?: boolean } = {}
): Promise<{ cardId: string } | { error: string }> {
  const p = await findProposal("card", proposalId)
  if (!p) return { error: "제안을 찾지 못했습니다" }
  if (p.status !== "pending") return { error: `이미 처리된 제안입니다 (${p.status})` }
  const pl = cardPayloadOf(p.payload)
  const targetId = p.op === "update" ? p.objectId : null

  const content = pl.content as Prisma.InputJsonValue
  const authorKind = "AI" as const

  let cardId: string
  try {
    cardId = await prisma.$transaction(async (tx) => {
      await setActor(tx, opts.auto ? "ai" : "human")
      let id: string
      let version: number
      if (targetId) {
        const cur = await tx.omnisCard.findUnique({ where: { id: targetId }, select: { version: true, sourceRefs: true } })
        if (!cur) throw new Error("카드가 사라졌습니다")
        version = cur.version + 1
        await tx.omnisCard.update({
          where: { id: targetId },
          data: {
            title: pl.title,
            content,
            version,
            updatedById: opts.userId ?? null,
            sourceRefs: mergeSourceRefs(cur.sourceRefs, pl.source_refs ?? []) as unknown as Prisma.InputJsonValue,
            aiUpdatedAt: new Date(),
          },
        })
        id = targetId
      } else {
        if (!pl.category) throw new Error("분류가 없습니다")
        const createdCard = await tx.omnisCard.create({
          data: {
            categoryId: pl.category,
            title: pl.title,
            content,
            tags: [],
            updatedById: opts.userId ?? null,
            sourceRefs: (pl.source_refs ?? []) as unknown as Prisma.InputJsonValue,
            aiUpdatedAt: new Date(),
          },
        })
        id = createdCard.id
        version = createdCard.version
      }

      await tx.omnisCardVersion.create({
        data: { cardId: id, content, version, createdById: opts.userId ?? null, authorKind },
      })
      await markDecided(tx, p, { status: opts.auto ? "auto_applied" : "accepted", userId: opts.userId, objectId: id })
      return id
    })
  } catch (err) {
    if (err instanceof Error && (err.message === "카드가 사라졌습니다" || err.message === "분류가 없습니다")) return { error: err.message }
    throw err
  }

  // 색인·파일은 트랜잭션 밖에서 (실패해도 카드는 남는다)
  const body = JSON.stringify(pl.content, null, 2)
  try {
    if (targetId) saveAndCommit(cardId, pl.title, body, opts.auto ? "Omnis AI (자동)" : "Omnis AI")
    else initCardFile(cardId, pl.title, body)
  } catch (err) {
    console.error("[card-proposals] git 기록 실패", { cardId, err })
  }
  await syncEmbeddingsSafe("OMNIS_CARD", cardId, opts.userId)
  await writeActivity({
    userId: opts.userId,
    action: targetId ? "omnis.updated" : "omnis.created",
    entity: "OMNIS_CARD",
    entityId: cardId,
    title: `${opts.auto ? "AI 자동 반영" : "AI 제안 수락"}: ${pl.title}`,
  })
  return { cardId }
}

export async function rejectProposal(proposalId: string, userId?: string): Promise<{ ok: true } | { error: string }> {
  const p = await findProposal("card", proposalId)
  if (!p) return { error: "제안을 찾지 못했습니다" }
  if (p.status !== "pending") return { error: `이미 처리된 제안입니다 (${p.status})` }
  await markDecided(prisma, p, { status: "rejected", userId })
  return { ok: true }
}

/**
 * 반영한 것을 되돌린다. 카드를 직전 판으로 돌리고, 수락률에 거절로 반영한다.
 * 이게 자동 모드를 스스로 끄는 장치다.
 */
export async function revertProposal(proposalId: string, userId?: string): Promise<{ ok: true } | { error: string }> {
  const p = await findProposal("card", proposalId)
  if (!p) return { error: "제안을 찾지 못했습니다" }
  if (p.status !== "auto_applied" && p.status !== "accepted") return { error: "되돌릴 수 있는 제안이 아닙니다" }
  if (p.revertedAt) return { error: "이미 되돌렸습니다" }
  const cardId = p.objectId
  if (!cardId) return { error: "대상 카드가 없습니다" }

  const versions = await prisma.omnisCardVersion.findMany({
    where: { cardId },
    orderBy: { version: "desc" },
    take: 2,
  })
  const prev = versions[1]

  await prisma.$transaction(async (tx) => {
    await setActor(tx, "human")
    if (prev) {
      const cur = await tx.omnisCard.findUnique({ where: { id: cardId }, select: { version: true } })
      const nextVersion = (cur?.version ?? prev.version) + 1
      await tx.omnisCard.update({
        where: { id: cardId },
        data: { content: prev.content as Prisma.InputJsonValue, version: nextVersion, updatedById: userId ?? null },
      })
      await tx.omnisCardVersion.create({
        data: {
          cardId,
          content: prev.content as Prisma.InputJsonValue,
          version: nextVersion,
          createdById: userId ?? null,
          authorKind: "HUMAN",
        },
      })
    } else {
      // 이 제안이 만든 첫 판이면 카드를 지운다. 제안 · 근거에서 대상을 먼저 뗀다
      await tx.evidence.updateMany({ where: { proposalId }, data: { objectId: null } })
      await tx.omnisCard.delete({ where: { id: cardId } })
    }
    await tx.proposal.update({
      where: { id: proposalId },
      data: { revertedAt: new Date(), decidedById: userId ?? null, decidedAt: new Date(), ...(prev ? {} : { objectId: null }) },
    })
  })

  if (prev) await syncEmbeddingsSafe("OMNIS_CARD", cardId, userId)
  await writeActivity({
    userId,
    action: "omnis.updated",
    entity: "OMNIS_CARD",
    entityId: cardId,
    title: `AI 반영 되돌림: ${p.title}`,
  })
  return { ok: true }
}

/** 업무 완료 트리거 — 호출부에서 `void` 로 부른다. 여기서 절대 던지지 않는다 */
export function proposeFromTaskSafe(taskId: string, opts: { trigger?: string; userId?: string } = {}): void {
  void proposeFromTask(taskId, opts)
    .then((r) => {
      if (r.created > 0) console.log(`[card-proposals] 업무 ${taskId} → 제안 ${r.created}건`)
    })
    .catch((err) => console.error("[card-proposals] 제안 실패", { taskId, err }))
}
