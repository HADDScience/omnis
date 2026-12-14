// 옴니스 코어 C3 — 관계 가리기. 새로 뽑은 사실이 이미 있는 것(연혁 · 대기 제안 · 판단한 제안)과 어떤 관계인가.
// 순수(prisma 없음). 모델 호출은 pipeline 이 한다(Caller stage "relate").
//
// 질문은 한 번에 묻는다 — 같은 일(SAME) · 고침(FIX) · 새 일(NEW) + 항목 번호. 실험(2026-12-04, 54문항):
//   한 번에 묻기 · Gemini flash-lite 81.5~83.3%, 새 일을 같은 일로 합친 것 0건. 두 단계 질문은 63.0% 로 떨어져 쓰지 않는다.
// 후보는 규칙으로 고른다(제목 글자 겹침 + 날짜 + 종류). 대기 · 판단한 제안은 임베딩이 없어서다 — 실험은 임베딩 상위 5개였다.
import { isResultNotice } from "../classify/prompts"
import { titleSimilarity } from "@/lib/record-proposals"

export type RelateSwitch = "off" | "gemini" | "jev"

/**
 * OMNIS_COLLECT_RELATE — jev(기본, 2026-12-14 정우창 「제브로 바꿔줘」) | gemini | off. off 면 C2 처럼 규칙(isSameEvent)만 쓴다.
 * jev: Vercel AI Gateway 의 typesafe-ai/jev-1.14.0(ZDR). 실패 · 시간 초과면 그 건만 Gemini 로 되돌아간다. 모르는 값은 jev
 */
export function relateSwitch(v: string | undefined = process.env.OMNIS_COLLECT_RELATE): RelateSwitch {
  const s = (v ?? "").trim().toLowerCase()
  return s === "off" || s === "gemini" ? s : "jev"
}

export type Relation = "same" | "fix" | "new"

/** 비교할 이미 있는 것 하나 */
export interface RelateCandidate {
  /** record: CompanyRecord.id · proposal: Proposal.id */
  ref: { kind: "record" | "proposal"; id: string; status?: string }
  title: string
  date: Date | null
  /** RecordKind(AWARD …) */
  kind: string | null
  organizer: string | null
  periodRaw: string | null
}

export const RELATE_TOP = 5
const DAY_MS = 86_400_000

/** 후보 고르기 — 제목이 조금이라도 겹치는 것 중 점수가 높은 5개. 날짜가 가깝고 종류가 같으면 더한다 */
export function rankCandidates(
  fact: { title: string; date: Date | null; kind: string | null },
  pool: readonly RelateCandidate[],
  top = RELATE_TOP
): RelateCandidate[] {
  const scored = pool.flatMap((c) => {
    const sim = titleSimilarity(fact.title, c.title)
    if (sim < 0.12) return []
    let s = sim
    if (fact.date && c.date) {
      const days = Math.abs(fact.date.getTime() - c.date.getTime()) / DAY_MS
      s += days <= 7 ? 0.15 : days <= 45 ? 0.05 : days > 300 ? -0.1 : 0
    }
    if (fact.kind && c.kind && fact.kind === c.kind) s += 0.05
    return [{ c, s }]
  })
  return scored.sort((a, b) => b.s - a.s).slice(0, top).map((x) => x.c)
}

const STATUS_LABEL: Record<string, string> = { pending: "대기 제안", accepted: "채택한 제안", auto_applied: "자동 등록한 제안", rejected: "거절한 제안" }

/** 후보 한 줄 — 실험의 모양 그대로(「[연혁·종류] 제목 | 날짜 | 주관 …」) */
export function candidateLine(c: RelateCandidate): string {
  const head = c.ref.kind === "record" ? "연혁" : (STATUS_LABEL[c.ref.status ?? ""] ?? "제안")
  const date = c.date ? c.date.toISOString().slice(0, 10) : c.periodRaw
  return [`[${head}·${(c.kind ?? "").toLowerCase()}] ${c.title}`, date, c.organizer ? `주관 ${c.organizer}` : null].filter(Boolean).join(" | ")
}

/** 앞 일정의 결과를 알리는 글은 고침이 아니다(계획서 C3 할 일) — 지시문에 같은 규칙을 둔다 */
export const RESULT_RULE =
  "A post that announces the RESULT of an earlier event or application (e.g. 미선정 · 선정 · 완료 · 결과 발표 · 다녀왔습니다) is not a FIX: it does not change the earlier plan's values. Treat it as NEW."

/** 실험의 한 번에 묻기 지시문 + 결과 규칙 */
export const RELATE_INSTRUCTIONS =
  "The state holds a NEW piece of information from a Korean company's internal chat (line '새 정보'), and numbered EXISTING items the company already has " +
  "(history records, pending or decided proposals). Decide how the new information relates to the existing items. " +
  "SAME: it is about the same event/fact as an existing item and states nothing that contradicts it (extra details are fine). " +
  "FIX: it is about the same event/fact as an existing item but changes one of its values (date, time, place, organizer, status, amount, title) or cancels it. " +
  "NEW: it is about a different event/fact, even if similar (another year, another round, a related but separate activity). " +
  RESULT_RULE

export function relatePrompt(fact: { at: Date; task: string | null; text: string; title: string }, cands: readonly RelateCandidate[]): string {
  const when = new Date(fact.at.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
  const head = `(${when}${fact.task ? `, 업무 「${fact.task}」` : ""}) ${fact.text.replace(/\s+/g, " ").slice(0, 600)} — 뽑은 사실: ${fact.title}`
  return (
    RELATE_INSTRUCTIONS +
    '\nAnswer only JSON: {"rel":"SAME|FIX|NEW","item":<number or 0>}\n\n' +
    `새 정보: ${head}\n\n` +
    cands.map((c, i) => `${i + 1}. ${candidateLine(c)}`).join("\n")
  )
}

// ─── Jev(TypeSafe System One) — 한 번에 묻기를 고르기 하나로 ───
// SAME · FIX · NEW + 번호를 선택지 2n+1 개로 편다: S1…Sn(i번과 같은 일) · F1…Fn(i번을 고침) · N(새 일).
// 지시문은 Gemini 와 같은 RELATE_INSTRUCTIONS(결과 규칙 포함). 새 일은 마지막에 둔다(12/3 실험 — 첫 선택지 쏠림 회피).
// 키를 「0」 으로 하면 JS 객체가 정수 키를 맨 앞으로 올려 마지막에 둘 수 없다 — 그래서 N

export interface JevQuestion {
  state: string
  instructions: string
  criteria: Record<string, string>
}

export function jevRelateQuestion(fact: { at: Date; task: string | null; text: string; title: string }, cands: readonly RelateCandidate[]): JevQuestion {
  const when = new Date(fact.at.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
  const state = `새 정보: (${when}${fact.task ? `, 업무 「${fact.task}」` : ""}) ${fact.text.replace(/\s+/g, " ").slice(0, 600)} — 뽑은 사실: ${fact.title}`
  const criteria: Record<string, string> = {}
  cands.forEach((c, i) => {
    criteria[`S${i + 1}`] = `SAME as existing item ${i + 1} (same event/fact, nothing contradicts it): ${candidateLine(c)}`
  })
  cands.forEach((c, i) => {
    criteria[`F${i + 1}`] = `FIX of existing item ${i + 1} (same event/fact, but changes a value or cancels it): ${candidateLine(c)}`
  })
  criteria.N = "NEW: a different event/fact from every existing item (or a result announcement of an earlier one)."
  return { state, instructions: RELATE_INSTRUCTIONS + " Pick exactly one option.", criteria }
}

/** Jev 의 고른 값 → 관계. 모르는 값 · 범위 밖 번호면 null(새 일로 다룬다 — parseRelate 와 같다) */
export function parseJevRelate(choice: string, n: number): { rel: Relation; item: number | null } | null {
  if (choice === "N") return { rel: "new", item: null }
  const m = /^([SF])(\d+)$/.exec(choice)
  if (!m) return null
  const item = Number(m[2])
  if (item < 1 || item > n) return null
  return { rel: m[1] === "S" ? "same" : "fix", item }
}

/** 두 판정이 같은가 — dry 비교용. 새 일끼리는 번호를 보지 않는다 */
export const sameVerdict = (a: { rel: Relation; item: number | null } | null, b: { rel: Relation; item: number | null } | null): boolean =>
  (a?.rel ?? "new") === (b?.rel ?? "new") && ((a?.rel ?? "new") === "new" || a?.item === b?.item)

/** 응답 해석 — 번호가 범위 밖이거나 모양이 틀리면 null(새 일로 다룬다) */
export function parseRelate(text: string, n: number): { rel: Relation; item: number | null } | null {
  const m = /\{[\s\S]*\}/.exec(text)
  if (!m) return null
  let j: { rel?: unknown; item?: unknown }
  try {
    j = JSON.parse(m[0])
  } catch {
    return null
  }
  const rel = typeof j.rel === "string" ? j.rel.trim().toUpperCase() : ""
  if (rel === "NEW") return { rel: "new", item: null }
  if (rel !== "SAME" && rel !== "FIX") return null
  const item = Number(j.item)
  if (!Number.isInteger(item) || item < 1 || item > n) return null
  return { rel: rel === "SAME" ? "same" : "fix", item }
}

export interface Decided {
  rel: Relation
  target: RelateCandidate | null
  /** 모델 판정과 달라진 까닭 */
  why: "model" | "result_notice" | "date_differs" | "unparsed" | "no_candidates"
}

/**
 * 모델 판정 → 반영할 관계.
 * - 고침인데 이번 글이 앞 일정의 결과를 알리면(isResultNotice) 새 일 — 결과는 고침이 아니다(계획서 C3)
 * - 같은 일인데 날짜가 다르면 고침(설계 2판 C-2 「같음인데 칸 값이 다르면 고침」)
 */
export function decideRelation(
  parsed: { rel: Relation; item: number | null } | null,
  cands: readonly RelateCandidate[],
  fact: { text: string; date: Date | null }
): Decided {
  if (cands.length === 0) return { rel: "new", target: null, why: "no_candidates" }
  if (!parsed) return { rel: "new", target: null, why: "unparsed" }
  if (parsed.rel === "new" || parsed.item === null) return { rel: "new", target: null, why: "model" }
  const target = cands[parsed.item - 1]
  if (parsed.rel === "fix" && isResultNotice(fact.text)) return { rel: "new", target: null, why: "result_notice" }
  if (parsed.rel === "same" && fact.date && target.date && fact.date.getTime() !== target.date.getTime()) return { rel: "fix", target, why: "date_differs" }
  return { rel: parsed.rel, target, why: "model" }
}
