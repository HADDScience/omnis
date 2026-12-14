// on 일 때만 — 단계 F(저장) · G(자동 승인). 실행 기록 · 하루 기록은 dry 도 남긴다.
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import { createProposal } from "@/lib/objects/proposal-store"
import { acceptRecordProposal, autoApplicable } from "@/lib/record-proposals"
import { kstDayKey } from "@/lib/ai-budget-rules"
import type { RunResult } from "./pipeline"
import { outsideTitle, type OutsideSummary } from "./outside"
import { CLASSIFY_DAY_ACTION, CLASSIFY_ENTITY, CLASSIFY_RUN_ACTION, CLASSIFY_TRIGGER, kstDayStartOf } from "./source"

export const newRunId = () => randomUUID()

/** 단계 F · G — 제안을 근거와 함께 만들고, 같은 사건의 대기 제안을 superseded 로 묶고, 기준을 넘으면 자동 등록 */
export async function applyActions(
  res: RunResult,
  runId: string
): Promise<{ created: number; superseded: number; autoApplied: number; failed: number; linked?: number; updateProposals?: number }> {
  let created = 0
  let superseded = 0
  let autoApplied = 0
  let failed = 0
  const c3 = await applyRelated(res, runId)
  for (const a of res.actions) {
    try {
      const p = await createProposal({
        typeKey: a.typeKey,
        op: "create",
        title: a.title,
        reason: a.reason,
        confidence: a.confidence,
        payload: a.payload as unknown as Record<string, unknown>,
        trigger: CLASSIFY_TRIGGER,
        triggerRef: `classify:${runId}`,
        evidence: a.evidence,
      })
      created++
      if (a.supersede.length) {
        const u = await prisma.proposal.updateMany({ where: { id: { in: a.supersede }, status: "pending" }, data: { status: "superseded", supersededById: p.id } })
        superseded += u.count
      }
      if (await autoApplicable(a.payload, p.needsWiden)) {
        const r = await acceptRecordProposal(p.id, { auto: true })
        if ("ok" in r) autoApplied++
      }
    } catch (err) {
      failed++
      console.error("[classify] 제안 저장 실패", { title: a.title, err })
    }
  }
  return { created, superseded, autoApplied, failed: failed + (c3?.failed ?? 0), ...(c3 ? { linked: c3.linked, updateProposals: c3.updateProposals } : {}) }
}

/**
 * C3 관계 가리기의 반영 — 같음이면 근거만 더하고(새 제안 없음), 채택된 연혁의 고침이면 고치기 제안(op update)을 올린다.
 * 고치기 제안은 자동 반영하지 않는다. 새벽 분류는 links · updates 가 없어 아무것도 하지 않는다(null)
 */
async function applyRelated(res: RunResult, runId: string): Promise<{ linked: number; updateProposals: number; failed: number } | null> {
  if (!res.links && !res.updates) return null
  let linked = 0
  let updateProposals = 0
  let failed = 0
  for (const l of res.links ?? []) {
    try {
      await prisma.evidence.createMany({
        data: l.evidence.map((e) => ({
          ...e,
          typeKey: l.typeKey,
          proposalId: l.target.kind === "proposal" ? l.target.id : null,
          objectId: l.target.kind === "record" ? l.target.id : null,
        })),
      })
      linked++
    } catch (err) {
      failed++
      console.error("[collect] 근거 더하기 실패", { title: l.title, err })
    }
  }
  for (const u of res.updates ?? []) {
    try {
      await createProposal({
        typeKey: u.typeKey,
        op: "update",
        objectId: u.objectId,
        title: u.title,
        reason: u.reason,
        confidence: u.confidence,
        payload: u.payload as unknown as Record<string, unknown>,
        trigger: CLASSIFY_TRIGGER,
        triggerRef: `classify:${runId}`,
        evidence: u.evidence,
      })
      updateProposals++
    } catch (err) {
      failed++
      console.error("[collect] 고치기 제안 저장 실패", { title: u.title, err })
    }
  }
  return { linked, updateProposals, failed }
}

const SAMPLE_MAX = 60

/** 실행 한 번 — ActivityLog(CLASSIFY · 비공개 목록). seen 은 다음 실행이 같은 글을 다시 보지 않게 하는 데 쓴다 */
export async function writeRunLog(
  runId: string,
  res: RunResult,
  applied: Awaited<ReturnType<typeof applyActions>> | null,
  trigger: string,
  /** 원천 밖 글 수(C0) — 없으면 제목 · 기록에 넣지 않는다 */
  outside?: OutsideSummary,
  /** 글마다 처리(C2) — 제목 머리말(「글마다」)과 기록에 더할 칸(글 id · 넣은 맥락) */
  extra?: { label?: string; meta?: Record<string, unknown> }
) {
  const made = applied?.created ?? res.actions.length
  const { actions, links, updates, ...rest } = res
  const data = {
    userId: null,
    action: CLASSIFY_RUN_ACTION,
    entity: CLASSIFY_ENTITY,
    entityId: res.mode,
    title: runTitle(res, made, outside, extra?.label),
    metadata: JSON.parse(
      JSON.stringify({ ...rest, trigger, applied, actionsCount: actions.length, ...(links || updates ? { linksCount: links?.length ?? 0, updatesCount: updates?.length ?? 0 } : {}), samples: res.samples.slice(0, SAMPLE_MAX), ...(outside ? { outside } : {}), ...(extra?.meta ?? {}) })
    ),
  }
  // 글마다 처리(C2)는 먼저 잡아 둔 같은 id 의 줄을 채운다. 새벽 분류는 새 id 라 만든다
  await prisma.activityLog.upsert({ where: { id: runId }, create: { id: runId, ...data }, update: data })
}

/** 실행 기록 제목 — 사람이 목록에서 읽는 한 줄 */
export function runTitle(res: Pick<RunResult, "mode" | "messages" | "pickCandidates" | "costKrw"> & Partial<Pick<RunResult, "relateJev">>, made: number, outside?: OutsideSummary, label = "분류"): string {
  // 원은 Jev 를 포함한 합계. Jev 를 불렀으면 부른 수 · Gemini 로 되돌아간 수를 붙인다
  const jev = res.relateJev ? ` · Jev ${res.relateJev.calls}${res.relateJev.fallbacks ? ` (Gemini 되돌림 ${res.relateJev.fallbacks})` : ""}` : ""
  const head = `${label} ${res.mode} · 글 ${res.messages} → 후보 ${res.pickCandidates} → ${res.mode === "on" ? "제안" : "제안했을 것"} ${made} · ${res.costKrw.total.toFixed(1)}원${jev}`
  return outside ? head + outsideTitle(outside) : head
}

export interface DaySummary {
  day: string
  runs: number
  calls: number
  costKrw: number
  messages: number
  candidates: number
  /** dry 는 「만들었을 것」, on 은 만든 것 */
  proposals: number
  capped: number
  quoteMismatch: number
  fieldDropped: number
  fieldFilled: number
}

/** 한국 날짜 하루의 분류 비용 · 건수 — AiUsage(feature classify 새벽 · classify.collect 글마다) + 그날 실행 기록. 이미 남겼으면 건너뛴다 */
export async function recordClassifyDay(day: Date): Promise<DaySummary | null> {
  const start = kstDayStartOf(day)
  const end = new Date(start.getTime() + 86_400_000)
  const key = kstDayKey(start)
  const exists = await prisma.activityLog.findFirst({ where: { entity: CLASSIFY_ENTITY, action: CLASSIFY_DAY_ACTION, entityId: key }, select: { id: true } })
  if (exists) return null
  const [usage, runs] = await Promise.all([
    prisma.aiUsage.aggregate({ where: { feature: { startsWith: "classify" }, createdAt: { gte: start, lt: end } }, _sum: { costKrw: true }, _count: true }),
    prisma.activityLog.findMany({ where: { entity: CLASSIFY_ENTITY, action: CLASSIFY_RUN_ACTION, createdAt: { gte: start, lt: end } }, select: { metadata: true } }),
  ])
  const s: DaySummary = { day: key, runs: runs.length, calls: usage._count, costKrw: Math.round(Number(usage._sum.costKrw ?? 0) * 10) / 10, messages: 0, candidates: 0, proposals: 0, capped: 0, quoteMismatch: 0, fieldDropped: 0, fieldFilled: 0 }
  for (const r of runs) {
    const m = (r.metadata ?? {}) as Partial<RunResult> & { applied?: { created: number } | null; actionsCount?: number }
    s.messages += m.messages ?? 0
    s.candidates += m.pickCandidates ?? 0
    s.proposals += m.applied?.created ?? m.actionsCount ?? 0
    s.capped += m.outcomes?.capped ?? 0
    s.quoteMismatch += m.outcomes?.quote_mismatch ?? 0
    for (const f of Object.values(m.fields ?? {})) {
      s.fieldDropped += f.dropped
      s.fieldFilled += f.filled
    }
  }
  if (s.runs === 0 && s.calls === 0) return null
  await prisma.activityLog.create({
    data: {
      userId: null,
      action: CLASSIFY_DAY_ACTION,
      entity: CLASSIFY_ENTITY,
      entityId: key,
      title: `분류 하루 ${key} · 실행 ${s.runs} · 호출 ${s.calls} · ${s.costKrw}원 · 제안 ${s.proposals}`,
      metadata: JSON.parse(JSON.stringify(s)),
    },
  })
  return s
}
