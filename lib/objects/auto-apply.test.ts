// 자동 승인 일반화(P7) — 옛 두 계산(연혁 typeStats · 카드 acceptanceStats)과 같은 입력 → 같은 결과.
// 옛 계산은 P7 직전(main 9159456)의 lib/record-proposals.ts · lib/card-proposals.ts 를 그대로 옮겨 둔 것이다.
import assert from "node:assert/strict"
import { test } from "node:test"
import { canAutoApply, groupKeyOf, groupStats, humanVerdict, type Decision } from "./auto-apply"
import { recordType } from "./types/record"
import { cardType } from "./types/card"
import { canAutoApply as recordCanAutoApply, typeStats as recordTypeStats, type Decision as RecordDecision } from "../record-proposals"

// ─── 옛 계산(그대로) ───

type Kind = "GRANT" | "AWARD" | "FORUM" | "MILESTONE"
type Grade = "MAJOR" | "GENERAL"
interface OldRecordDecision {
  kind: Kind
  grade: Grade
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "AUTO_APPLIED" | "SUPERSEDED"
  edited: boolean
  revertedAt: Date | null
  decidedAt: Date | null
}
function oldHumanVerdict(d: OldRecordDecision): "match" | "miss" | null {
  if (d.status === "ACCEPTED") return d.edited ? "miss" : "match"
  if (d.status === "REJECTED") return "miss"
  if (d.status === "AUTO_APPLIED" && d.revertedAt) return "miss"
  return null
}
function oldTypeStats(decisions: OldRecordDecision[]) {
  const groups = new Map<string, OldRecordDecision[]>()
  for (const d of decisions) {
    const k = `${d.kind}:${d.grade}`
    groups.set(k, [...(groups.get(k) ?? []), d])
  }
  const out: { kind: Kind; grade: Grade; decided: number; matched: number; rate: number | null; streak: number; auto: boolean }[] = []
  for (const [key, list] of groups) {
    const [kind, grade] = key.split(":") as [Kind, Grade]
    const judged = list
      .map((d) => ({ v: oldHumanVerdict(d), at: (d.revertedAt ?? d.decidedAt)?.getTime() ?? 0 }))
      .filter((x): x is { v: "match" | "miss"; at: number } => x.v !== null)
      .sort((a, b) => b.at - a.at)
    const matched = judged.filter((x) => x.v === "match").length
    let streak = 0
    for (const x of judged) {
      if (x.v !== "match") break
      streak++
    }
    const rate = judged.length ? matched / judged.length : null
    out.push({ kind, grade, decided: judged.length, matched, rate, streak, auto: grade === "GENERAL" && judged.length >= 20 && rate !== null && rate >= 0.9 && streak >= 3 })
  }
  return out.sort((a, b) => b.decided - a.decided)
}
function oldCanAutoApply(p: { kind: Kind; grade: Grade; confidential: boolean }, stats: ReturnType<typeof oldTypeStats>) {
  if (p.grade !== "GENERAL" || p.confidential) return false
  return stats.some((s) => s.kind === p.kind && s.grade === p.grade && s.auto)
}

interface OldCardRow {
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "AUTO_APPLIED" | "SUPERSEDED"
  revertedAt: Date | null
  decidedAt: Date | null
}
/** 옛 acceptanceStats 의 계산 부분 — DB 조건(ACCEPTED · REJECTED · 되돌린 AUTO_APPLIED, decidedAt 내림차순 50건)을 배열로 */
function oldCardStats(rows: OldCardRow[]) {
  const decidedRows = rows
    .filter((r) => r.status === "ACCEPTED" || r.status === "REJECTED" || (r.status === "AUTO_APPLIED" && r.revertedAt !== null))
    .sort((a, b) => (b.decidedAt?.getTime() ?? 0) - (a.decidedAt?.getTime() ?? 0))
    .slice(0, 50)
  const accepted = decidedRows.filter((r) => r.status === "ACCEPTED" && !r.revertedAt).length
  const decided = decidedRows.length
  const rate = decided > 0 ? accepted / decided : null
  return { decided, accepted, rejected: decided - accepted, rate, auto: decided >= 20 && rate !== null && rate >= 0.8, needMore: Math.max(20 - decided, 0) }
}

// ─── 무작위 입력 — 실제 데이터의 불변식을 지킨다 ───
// 연혁: 되돌리면 revertedAt ≥ decidedAt, 사람이 채택한 것을 되돌리면 REJECTED + revertedAt. 카드: 되돌리면 decidedAt = revertedAt

let seed = 7
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]
let clock = Date.UTC(2026, 0, 1)
const tick = () => new Date((clock += 1000 + Math.floor(rnd() * 100_000)))

function randomRecord(n: number, bias: number): OldRecordDecision[] {
  return Array.from({ length: n }, () => {
    const kind = pick(["GRANT", "AWARD", "FORUM", "MILESTONE"] as const)
    const grade = rnd() < 0.3 ? "MAJOR" : "GENERAL"
    const r = rnd()
    const decidedAt = tick()
    if (r < bias) return { kind, grade, status: "ACCEPTED", edited: rnd() < 0.05, revertedAt: null, decidedAt }
    if (r < bias + 0.05) return { kind, grade, status: "REJECTED", edited: false, revertedAt: tick(), decidedAt }
    if (r < bias + 0.1) return { kind, grade, status: "REJECTED", edited: false, revertedAt: null, decidedAt }
    if (r < bias + 0.15) return { kind, grade, status: "AUTO_APPLIED", edited: false, revertedAt: rnd() < 0.5 ? tick() : null, decidedAt }
    return { kind, grade, status: pick(["PENDING", "SUPERSEDED"] as const), edited: false, revertedAt: null, decidedAt: null }
  })
}

function randomCard(n: number, bias: number): OldCardRow[] {
  return Array.from({ length: n }, () => {
    const r = rnd()
    const at = tick()
    if (r < bias) return rnd() < 0.1 ? { status: "ACCEPTED", revertedAt: at, decidedAt: at } : { status: "ACCEPTED", revertedAt: null, decidedAt: at }
    if (r < bias + 0.1) return { status: "REJECTED", revertedAt: null, decidedAt: at }
    if (r < bias + 0.2) return rnd() < 0.5 ? { status: "AUTO_APPLIED", revertedAt: at, decidedAt: at } : { status: "AUTO_APPLIED", revertedAt: null, decidedAt: at }
    return { status: pick(["PENDING", "SUPERSEDED"] as const), revertedAt: null, decidedAt: null }
  })
}

const RULE = recordType.autoApply!
const recordGroup = (kind: string, grade: string) => groupKeyOf(RULE, { kind: kind.toLowerCase(), grade: grade.toLowerCase() })
const toCore = (d: OldRecordDecision): Decision => ({ group: recordGroup(d.kind, d.grade), status: d.status.toLowerCase() as Decision["status"], edited: d.edited, revertedAt: d.revertedAt, decidedAt: d.decidedAt })

test("연혁 — 옛 typeStats 와 같다(무작위 300회 · 묶음 · 비율 · 연속 · 자동)", () => {
  for (let i = 0; i < 300; i++) {
    const input = randomRecord(Math.floor(rnd() * 120), 0.6 + rnd() * 0.35)
    const old = oldTypeStats(input)
    const now = groupStats(input.map(toCore), RULE)
    const key = (x: { decided: number; matched: number; rate: number | null; streak: number; auto: boolean }) => [x.decided, x.matched, x.rate, x.streak, x.auto]
    const oldMap = new Map(old.map((s) => [recordGroup(s.kind, s.grade), key(s)]))
    const newMap = new Map(now.map((s) => [s.group, key(s)]))
    assert.deepEqual(newMap, oldMap, `회차 ${i}`)
    // 자동 등록 여부도 같다 — 종류 × 등급 × 대외비 모든 조합
    for (const kind of ["GRANT", "AWARD", "FORUM", "MILESTONE"] as const)
      for (const grade of ["MAJOR", "GENERAL"] as const)
        for (const confidential of [false, true]) {
          const payload = { kind: kind.toLowerCase(), grade: grade.toLowerCase(), confidential }
          assert.equal(canAutoApply(RULE, { payload, needsWiden: false }, now), oldCanAutoApply({ kind, grade, confidential }, old), `${i} ${kind} ${grade} ${confidential}`)
        }
  }
})

test("연혁 — 옛 모양 감싸개(typeStats · canAutoApply)도 같다", () => {
  for (let i = 0; i < 50; i++) {
    const input = randomRecord(60, 0.9)
    const old = oldTypeStats(input)
    const now = recordTypeStats(input as RecordDecision[])
    const k = (s: { kind: string; grade: string; decided: number; matched: number; rate: number | null; streak: number; auto: boolean }) => `${s.kind}:${s.grade}:${s.decided}:${s.matched}:${s.rate}:${s.streak}:${s.auto}`
    assert.deepEqual(now.map(k).sort(), old.map(k).sort())
    assert.equal(recordCanAutoApply({ kind: "FORUM", grade: "GENERAL", confidential: false }, now), oldCanAutoApply({ kind: "FORUM", grade: "GENERAL", confidential: false }, old))
  }
})

test("카드 — 옛 acceptanceStats 와 같다(무작위 300회 · 최근 50건 창)", () => {
  const rule = cardType.autoApply!
  for (let i = 0; i < 300; i++) {
    const input = randomCard(Math.floor(rnd() * 140), 0.5 + rnd() * 0.45)
    const old = oldCardStats(input)
    const s = groupStats(input.map((r) => ({ group: "", status: r.status.toLowerCase() as Decision["status"], edited: false, revertedAt: r.revertedAt, decidedAt: r.decidedAt })), rule)
    assert.equal(s.length, 1)
    assert.deepEqual(
      { decided: s[0].decided, accepted: s[0].matched, rejected: s[0].decided - s[0].matched, rate: s[0].rate, auto: s[0].auto, needMore: s[0].needMore },
      old,
      `회차 ${i}`
    )
  }
})

test("사람 판단만 센다 — 손대지 않은 자동 반영 · 대기 · 대체는 근거가 아니다", () => {
  const base = { edited: false, revertedAt: null, decidedAt: new Date() }
  assert.equal(humanVerdict({ ...base, status: "auto_applied" }), null)
  assert.equal(humanVerdict({ ...base, status: "pending" }), null)
  assert.equal(humanVerdict({ ...base, status: "superseded" }), null)
  assert.equal(humanVerdict({ ...base, status: "accepted", edited: true }), "miss")
  assert.equal(humanVerdict({ ...base, status: "accepted", revertedAt: new Date() }), "miss")
  assert.equal(humanVerdict({ ...base, status: "auto_applied", revertedAt: new Date() }), "miss")
})

test("늘 사람이 보는 것 — humanOnly 값 · 근거가 좁은 제안(needsWiden)", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ group: recordGroup("FORUM", "GENERAL"), status: "accepted" as const, edited: false, revertedAt: null, decidedAt: new Date(Date.UTC(2026, 0, i + 1)) }))
  const stats = groupStats(many, RULE)
  assert.ok(stats[0].auto)
  const payload = { kind: "forum", grade: "general", confidential: false }
  assert.equal(canAutoApply(RULE, { payload, needsWiden: false }, stats), true)
  assert.equal(canAutoApply(RULE, { payload, needsWiden: true }, stats), false)
  assert.equal(canAutoApply(RULE, { payload: { ...payload, confidential: true }, needsWiden: false }, stats), false)
  const major = groupStats(many.map((d) => ({ ...d, group: recordGroup("FORUM", "MAJOR") })), RULE)
  assert.equal(major[0].auto, false)
  assert.equal(canAutoApply(undefined, { payload, needsWiden: false }, stats), false)
})
