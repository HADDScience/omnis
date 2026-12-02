// 옴니스 코어 제안 도구 실행(P7) — 정의 lib/tools/defs-proposals.ts, 본체 lib/objects/proposals.ts.
// 옛 도구(list_record_proposals · list_card_proposals · decide_record_proposal · decide_card_proposal)도 여기 함수를 부른다 —
// 새 도구와 같은 목록 · 같은 판단 · 같은 글.
import { prisma } from "@/lib/db"
import type { Caller } from "@/lib/omnis-mcp"
import { RECORD_KINDS } from "@/lib/schemas/company"
import { toLegacyOption } from "@/lib/objects/index"
import { viewerForCaller } from "@/lib/objects/viewer"
import {
  decideProposal,
  getProposalView,
  listProposals,
  proposalStats,
  proposalsText,
  STATUS_LABEL,
  type ProposalFilterStatus,
  type Verdict,
} from "@/lib/objects/proposals"
import type { ProposalEdits } from "@/lib/record-proposals"
import { blocked, clip, str, type Planner, type PlanChange } from "./planned"

const STATUSES: readonly ProposalFilterStatus[] = ["pending", "decided", "all"]

/** 상태 값 — 새 도구는 pending · decided · all, 옛 도구는 PENDING · decided · all */
export function statusOf(v: unknown): ProposalFilterStatus {
  const s = str(v).toLowerCase()
  return (STATUSES as readonly string[]).includes(s) ? (s as ProposalFilterStatus) : "pending"
}

/** list_proposals — type 을 주면 그 유형만. 옛 list_record_proposals · list_card_proposals 도 이것을 부른다 */
export async function proposalsListText(args: Record<string, unknown>, caller: Caller, forceType?: "record" | "card"): Promise<{ text: string } | { error: string }> {
  const type = forceType ?? (str(args.type) || null)
  if (type && type !== "record" && type !== "card") return { error: "type 은 record · card 중 하나입니다" }
  const status = statusOf(args.status)
  const limit = Math.min(Math.max(Number(args.limit) || 40, 1), 100)
  const viewer = await viewerForCaller(caller)
  const [{ proposals }, stats] = await Promise.all([listProposals(viewer, { type, status, limit }), proposalStats(type)])
  return { text: proposalsText(proposals, stats, status) }
}

/** 연혁 고칠 칸 — 새 도구는 선택지 키(award · major), 옛 도구는 enum(AWARD · MAJOR). 둘 다 받는다 */
export function editsFromArgs(args: Record<string, unknown>): ProposalEdits {
  const e: ProposalEdits = {}
  if (typeof args.title === "string" && args.title.trim()) e.title = args.title.trim()
  if (typeof args.occurred_on === "string") e.occurredOn = args.occurred_on.trim() || null
  if (typeof args.kind === "string" && args.kind.trim()) {
    const k = args.kind.trim()
    const legacy = (RECORD_KINDS as readonly string[]).includes(k) ? k : toLegacyOption("record_kind", k)
    if (legacy) e.kind = legacy as ProposalEdits["kind"]
  }
  const g = str(args.grade).toUpperCase()
  if (g === "MAJOR" || g === "GENERAL") e.grade = g
  if (typeof args.confidential === "boolean") e.confidential = args.confidential
  if (typeof args.organizer === "string") e.organizer = args.organizer.trim()
  return e
}

const EDIT_LABEL: Record<string, string> = { title: "제목", occurredOn: "날짜", kind: "종류", grade: "등급", confidential: "대외비", organizer: "주관" }
const ACTION: Record<Verdict, string> = { accept: "채택", reject: "거절", revert: "되돌리기" }

function sectionsText(content: unknown): string {
  const sections = (content as { sections?: { title?: string; body?: string }[] } | null)?.sections ?? []
  return sections.map((s) => `${s.title ? `${s.title}: ` : ""}${s.body ?? ""}`).join(" / ").replace(/\s+/g, " ")
}

/**
 * decide_proposal 계획 — 미리보기(무엇이 → 어떻게)와 실행. expectType 이 있으면 그 유형 제안만(옛 도구 이름).
 * 앱 AI 확인 카드 · MCP confirm · 질문 경로 미리보기가 모두 이 계획을 본다.
 */
export function planDecide(expectType?: "record" | "card"): Planner {
  return async (args, caller) => {
    const action = str(args.action) as Verdict
    const id = str(args.proposal)
    const T = `AI 제안 ${ACTION[action] ?? "판단"}`
    if (!ACTION[action]) return blocked("AI 제안 판단", id, "action 은 accept · reject · revert 중 하나입니다")
    const viewer = await viewerForCaller(caller)
    const v = id ? await getProposalView(viewer, id) : null
    if (!v) return blocked(T, id || "(제안 없음)", "제안을 찾지 못했습니다 — list_proposals 의 proposal= 값을 넣으세요")
    if (expectType && v.typeKey !== expectType) return blocked(T, v.title, `${v.typeLabel} 제안입니다 — decide_proposal 로 판단하세요`)
    const edits = editsFromArgs(args)
    const hasEdits = Object.keys(edits).length > 0
    const target = `${v.typeLabel} · ${v.chips.map((c) => c.text).join(" · ")} · ${v.title}`
    if (hasEdits && v.typeKey !== "record") return blocked(T, target, "고쳐서 채택은 연혁 후보만 됩니다")
    if (hasEdits && action !== "accept") return blocked(T, target, "고칠 칸은 채택(accept)할 때만 줍니다")

    const changes: PlanChange[] = [{ label: "판단", before: STATUS_LABEL[v.status], after: ACTION[action] }]
    if (hasEdits) {
      const cur = v.payload
      const before: Record<string, unknown> = { title: cur.title, occurredOn: cur.starts_on, kind: cur.kind, grade: cur.grade, confidential: cur.confidential, organizer: cur.organizer }
      for (const [k, val] of Object.entries(edits)) changes.push({ label: EDIT_LABEL[k] ?? k, before: before[k] === null || before[k] === undefined ? null : String(before[k]), after: String(val ?? "(비움)") })
    }
    if (v.typeKey === "card" && action === "accept") {
      const cur = v.op === "update" && v.objectId ? await prisma.omnisCard.findUnique({ where: { id: v.objectId }, select: { content: true } }) : null
      changes.push({ label: "카드 본문", before: cur ? clip(sectionsText(cur.content), 400) : null, after: clip(v.body.map((b) => `${b.title ? `${b.title}: ` : ""}${b.text}`).join(" / ").replace(/\s+/g, " "), 400) })
    }
    const risk =
      v.typeKey === "record"
        ? action === "accept"
          ? "채택하면 회사 연혁 표에 한 줄이 생겨 지원서 · 과제 서식의 근거로 쓰입니다. 정확도에 반영됩니다."
          : action === "revert"
            ? "채택 · 자동 등록으로 만든 연혁을 지우고 정확도에 원안과 다름으로 셉니다."
            : "후보를 제외합니다. 정확도 집계에 남습니다."
        : action === "accept"
          ? "카드가 제안 내용으로 바뀌고(새 카드면 생기고) 수락률에 반영됩니다."
          : action === "revert"
            ? "반영된 내용을 원래대로 되돌리고 수락률에는 거절로 셉니다."
            : "제안을 닫고 수락률에 거절로 셉니다."
    const problem = !v.verdicts.includes(action)
      ? action === "revert"
        ? "되돌릴 수 있는 제안이 아닙니다(채택 · 자동 반영된 것만)"
        : `이미 판단한 제안입니다(${STATUS_LABEL[v.status]})`
      : undefined
    return {
      title: T,
      target,
      changes,
      risk,
      ...(v.needsWiden ? { warning: "근거가 일부 구성원만 보는 방에서 나왔습니다 — 채택하면 그 내용이 유형의 공개 범위로 넓어집니다" } : {}),
      ...(problem ? { problem } : {}),
      run: async () => {
        const r = await decideProposal(viewer, id, action, { userId: caller.userId, edits: hasEdits ? edits : undefined })
        return r.ok ? { ok: true, id, text: `${r.text}${r.objectId ? ` (${v.typeKey === "record" ? "연혁" : "카드"} id ${r.objectId})` : ""}` } : { ok: false, error: r.error }
      },
    }
  }
}

export const PROPOSAL_PLANNERS: Record<"decide_proposal", Planner> = { decide_proposal: planDecide() }
