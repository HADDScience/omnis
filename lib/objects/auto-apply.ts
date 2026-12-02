// 옴니스 코어 자동 승인(P7) — 유형마다 따로 있던 수락률 계산(연혁 typeStats · 카드 acceptanceStats)을 하나로 모은다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §5-3 「자동 승인 일반화」
//
// 규칙은 유형 정의의 autoApply(define.ts AutoApplyRule)에 있다.
// - 사람이 판단한 것만 센다. 손대지 않은 자동 반영은 사람이 본 것이 아니라 근거가 아니다 — 그것까지 세면 한번 켜진
//   자동 모드가 스스로를 정당화해 꺼지지 않는다. 자동 반영을 사람이 되돌리면 「원안과 다름」 으로 센다.
// - 묶음(groupBy 값)마다 따로 센다. 묶음이 기준을 넘으면 그 묶음만 자동으로 넘어간다.
// - humanOnly 값(연혁의 주요 등급 · 대외비)과 needsWiden(근거가 유형보다 좁다)은 정확도와 관계없이 늘 사람이 본다.
//
// 데이터 · 순수 함수만 둔다(prisma 를 들이지 않는다). 시험: lib/objects/auto-apply.test.ts — 옛 두 계산과 같은 입력 → 같은 결과
import type { AutoApplyRule } from "./define"
import type { ProposalStatus } from "./records"

/** 판단 한 건 — Proposal 행에서 이것만 읽는다 */
export interface Decision {
  /** autoGroup — groupKeyOf 로 만든 값 */
  group: string
  status: ProposalStatus
  /** 사람이 원안을 고쳐 채택했다 */
  edited: boolean
  revertedAt: Date | null
  decidedAt: Date | null
}

export interface GroupStats {
  group: string
  /** 묶음 키를 풀어 놓은 것 — { kind: "award", grade: "general" } */
  values: Record<string, string>
  /** 사람이 판단한 건수(채택 · 고쳐서 채택 · 거절 · 자동 반영을 되돌림). window 가 있으면 그 안의 수 */
  decided: number
  /** 그중 원안 그대로 채택 */
  matched: number
  rate: number | null
  /** 가장 최근부터 연달아 원안 그대로 채택한 건수 */
  streak: number
  /** 이 묶음은 자동 반영 중인가 */
  auto: boolean
  /** 판단이 몇 건 더 있어야 기준을 보나 */
  needMore: number
}

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v))

/** 제안 값 → 묶음 키. groupBy 가 비면 "" (유형 전체가 한 묶음) */
export function groupKeyOf(rule: Pick<AutoApplyRule, "groupBy">, payload: Record<string, unknown>): string {
  return rule.groupBy.map((k) => `${k}=${str(payload[k])}`).join(";")
}

/** 묶음 키 → 값 */
export function groupValues(group: string): Record<string, string> {
  if (!group) return {}
  return Object.fromEntries(group.split(";").map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]))
}

/** 이 값이면 늘 사람이 본다 */
export function humanOnlyHit(rule: Pick<AutoApplyRule, "humanOnly">, values: Record<string, unknown>): boolean {
  return (rule.humanOnly ?? []).some((h) => h.key in values && str(values[h.key]) === str(h.value))
}

/** 사람의 판단만 센다 — 되돌리지 않은 자동 반영 · 대기 · 대체됨은 null */
export function humanVerdict(d: Pick<Decision, "status" | "edited" | "revertedAt">): "match" | "miss" | null {
  if (d.status === "accepted") return d.edited || d.revertedAt ? "miss" : "match"
  if (d.status === "rejected") return "miss"
  if (d.status === "auto_applied" && d.revertedAt) return "miss"
  return null
}

/** 판단 시각 — 되돌렸으면 되돌린 때 */
const atOf = (d: Decision) => (d.revertedAt ?? d.decidedAt)?.getTime() ?? 0

/** 묶음마다 센다 — 들어온 판단에 있는 묶음 전부(옛 연혁 계산과 같다). 유형 전체가 한 묶음이면 판단이 없어도 돌려준다 */
export function groupStats(decisions: readonly Decision[], rule: AutoApplyRule): GroupStats[] {
  const groups = new Map<string, Decision[]>()
  for (const d of decisions) groups.set(d.group, [...(groups.get(d.group) ?? []), d])
  if (rule.groupBy.length === 0 && !groups.has("")) groups.set("", [])
  const out: GroupStats[] = []
  for (const [group, list] of groups) {
    let judged = list
      .map((d) => ({ v: humanVerdict(d), at: atOf(d) }))
      .filter((x): x is { v: "match" | "miss"; at: number } => x.v !== null)
      .sort((a, b) => b.at - a.at)
    if (rule.window) judged = judged.slice(0, rule.window)
    const matched = judged.filter((x) => x.v === "match").length
    let streak = 0
    for (const x of judged) {
      if (x.v !== "match") break
      streak++
    }
    const rate = judged.length ? matched / judged.length : null
    const values = groupValues(group)
    out.push({
      group,
      values,
      decided: judged.length,
      matched,
      rate,
      streak,
      auto:
        !humanOnlyHit(rule, values) &&
        judged.length >= rule.minDecided &&
        rate !== null &&
        rate >= rule.minRate &&
        streak >= rule.streak,
      needMore: Math.max(rule.minDecided - judged.length, 0),
    })
  }
  return out.sort((a, b) => b.decided - a.decided)
}

/** 이 제안을 사람 확인 없이 반영해도 되나 */
export function canAutoApply(
  rule: AutoApplyRule | undefined,
  proposal: { payload: Record<string, unknown>; needsWiden: boolean },
  stats: readonly GroupStats[]
): boolean {
  if (!rule || proposal.needsWiden) return false
  if (humanOnlyHit(rule, proposal.payload)) return false
  const g = groupKeyOf(rule, proposal.payload)
  return stats.some((s) => s.group === g && s.auto)
}
