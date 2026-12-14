// 분류 한 번 — 단계 A~E. DB 에 쓰지 않는다(무엇을 만들지 actions 로 돌려준다). 모델 호출은 call 로 받는다.
// 설계: mydocs/plans/2026-11-27-ontology-phase1.md §5-2. 첫 대상은 record(연혁 · 실적) 하나(Q2).
import type { RecordKind } from "@/generated/prisma/client"
import { RECORD_KINDS } from "@/lib/schemas/company"
import { recordType } from "@/lib/objects/types/record"
import { chatVisibility, evidenceVisibility, messageEvidence, needsWidenOf, type EvidenceDraft } from "@/lib/objects/evidence"
import { typeTokens } from "@/lib/objects/access"
import { dateOf, payloadOf, type ProposalFields, type RecordPayload } from "@/lib/record-payload"
import { confidentialFromSignals, isSameEvent, isSecretSignal, recordRulesText } from "@/lib/record-proposals"
import type { ClassifyConfig, ClassifyMode } from "./config"
import { batches, stageA, type ClassifyMsg, type DropReason } from "./filter"
import { collectPickRule, parsePick, parseRecordFill, pickPrompt, recordFillPrompt, RECORD_FILL_FIELDS, type PickCandidate } from "./prompts"
import type { ClassifyInput } from "./source"
import { decideRelation, jevRelateQuestion, parseJevRelate, parseRelate, rankCandidates, relatePrompt, sameVerdict, type RelateCandidate, type Relation } from "../collect/relate"
import { JevError, type JevCall } from "../collect/jev"

export type Stage = "pick" | "fill" | "relate"

export interface CallOut {
  text: string
  finishReason: string
  inputTokens: number
  outputTokens: number
  costKrw: number
}

export type Caller = (stage: Stage, prompt: string) => Promise<CallOut>

/** 하루 한도 같은 「더 부르지 말 것」 오류 — 실행을 멈춘다 */
export class StopRun extends Error {}

export interface CreateAction {
  typeKey: "record"
  fields: ProposalFields
  payload: RecordPayload
  title: string
  reason: string
  confidence: number
  evidence: EvidenceDraft[]
  /** 같은 사건의 대기 제안 — 새 제안을 만들고 이것들은 superseded 로 묶는다 */
  supersede: string[]
  /** 관계 가리기(C3) — 무엇과 어떤 관계로 판정했나. 제안 사유 뒤에 붙는 말(「전에 거절한 것과 비슷함」)도 */
  relation?: { rel: Relation; target: RelateCandidate["ref"] | null; note?: string }
}

/** C3 같음 — 이미 있는 것에 근거만 더한다(새 제안 없음) */
export interface LinkAction {
  typeKey: "record"
  target: RelateCandidate["ref"]
  title: string
  evidence: EvidenceDraft[]
}

/** C3 고침 — 채택된 연혁을 고치는 제안(op update). 늘 사람이 본다 */
export interface UpdateAction {
  typeKey: "record"
  objectId: string
  fields: ProposalFields
  payload: RecordPayload
  title: string
  reason: string
  confidence: number
  evidence: EvidenceDraft[]
}

export type Outcome =
  | "would_create" // dry: 만들었을 것
  | "created" // on: 만들 것(apply 가 실제로 만든다)
  | "capped" // 하루 상한
  | "other" // 다른 유형 — 저장하지 않고 센다
  | "exclude" // 단계 C 가 연혁 아님(EXCLUDE)
  | "quote_mismatch" // 필수 칸(제목)의 인용을 원문에서 못 찾음
  | "missing_field" // 필수 칸 없음(제목 · 종류)
  | "dup_record" // 이미 있는 연혁
  | "dup_decided" // 이미 판단한 제안
  | "dup_run" // 이번 실행에서 이미 올림
  | "truncated" // 출력 상한에 걸려 잘림
  | "bad_response" // 해석 실패
  | "call_failed"
  | "context_only" // 글마다 처리(C2): 이번 글 없이 앞 맥락만으로 낸 후보 — 그 글은 이미 처리했다
  | "would_link" // C3 같음: dry 면 근거만 더했을 것
  | "linked" // C3 같음: on
  | "would_update" // C3 고침(채택된 연혁): dry 면 고치기 제안을 올렸을 것
  | "updated" // C3 고침: on

export interface Sample {
  outcome: Outcome
  typeKey: string
  title: string
  reason: string
  confidence: number
  /** 단계 C 뒤 값 */
  kind?: string
  grade?: string
  confidential?: boolean
  startsOn?: string | null
  organizer?: string | null
  /** 근거 인용(앞 120자) */
  quotes: string[]
  /** 단계 B 가 짚은 글 — 사람이 표본을 볼 때 원문을 찾는다 */
  messageIds: string[]
  /** 버린 칸(인용 불일치) */
  droppedFields: string[]
  supersede?: number
  visibility?: string[]
  needsWiden?: boolean
  /** C3 관계 가리기 — 판정 · 까닭 · 대상 · 후보 수 · 판정한 모델 */
  relation?: {
    rel: Relation
    why: string
    target: RelateCandidate["ref"] | null
    candidates: number
    /** 판정을 낸 모델 — jev 를 켰는데 gemini 면 fallback 에 까닭이 있다 */
    engine?: "jev" | "gemini"
    fallback?: string
    /** Jev 가 고른 쪽의 확률 */
    p?: number
    /** dry 비교 — 두 모델의 판정을 나란히(on 은 Jev 만 부른다) */
    compare?: { jev: JudgedRelation | null; gemini: JudgedRelation | null; same: boolean }
  }
}

/** 한 모델의 관계 판정 — 해석 못 했으면 rel null */
export interface JudgedRelation {
  rel: Relation | null
  item: number | null
  p?: number
}

export interface RunResult {
  mode: ClassifyMode
  since: string
  until: string
  messages: number
  dropped: Record<DropReason, number>
  kept: number
  batches: number
  calls: { pick: number; fill: number; relate?: number }
  tokens: { input: number; output: number }
  costKrw: { pick: number; fill: number; relate?: number; total: number }
  pickCandidates: number
  pickBad: number
  outcomes: Partial<Record<Outcome, number>>
  /** 칸별 — 채운 수 · 인용을 못 찾아 버린 수 */
  fields: Record<string, { filled: number; dropped: number }>
  superseded: number
  stopped: string | null
  ms: number
  /** 이번에 본 글(단계 A 를 지난 것 + 단계 A 가 뺀 것 중 「seen」 아닌 것) — 다음 실행이 건너뛴다 */
  seen: string[]
  samples: Sample[]
  actions: CreateAction[]
  /** C3 — 관계 가리기를 켠 글마다 처리에서만 생긴다(새벽 분류는 늘 빈 목록) */
  links?: LinkAction[]
  updates?: UpdateAction[]
  /** Jev 관계 가리기 — 부른 수 · Gemini 로 되돌아간 수 · 비용(원). dry 는 두 모델을 같이 본 수 · 같은 판정 수 */
  relateJev?: { calls: number; fallbacks: number; costKrw: number; compared: number; agreed: number }
}

const KINDS = new Set<string>(RECORD_KINDS)
const kstToday = (now: Date) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)

export async function classify(
  input: ClassifyInput,
  cfg: ClassifyConfig,
  call: Caller,
  /** deadline(ms epoch) — 넘으면 남은 묶음을 다음 실행으로 넘긴다(본 글에 넣지 않는다) */
  opts: {
    mode: ClassifyMode
    now?: Date
    deadline?: number
    /** C3 관계 가리기 — 이 목록과 견준다. 주면 단계 D(isSameEvent 규칙) 대신 쓴다. 새벽 분류는 넘기지 않는다 */
    relatePool?: readonly RelateCandidate[]
    /**
     * 관계 가리기를 Jev 로(OMNIS_COLLECT_RELATE=jev). 실패 · 시간 초과면 그 건만 call("relate")(Gemini)로 되돌아간다.
     * dry 는 비교를 위해 Gemini 도 함께 부르고 판정은 Jev 를 쓴다. on 은 Jev 만
     */
    relateJev?: JevCall
  }
): Promise<RunResult> {
  const t0 = Date.now()
  const now = opts.now ?? new Date()
  const res: RunResult = {
    mode: opts.mode,
    since: input.since.toISOString(),
    until: input.until.toISOString(),
    messages: input.msgs.length,
    dropped: { system: 0, short: 0, greeting: 0, used: 0, seen: 0 },
    kept: 0,
    batches: 0,
    calls: { pick: 0, fill: 0 },
    tokens: { input: 0, output: 0 },
    costKrw: { pick: 0, fill: 0, total: 0 },
    pickCandidates: 0,
    pickBad: 0,
    outcomes: {},
    fields: Object.fromEntries(RECORD_FILL_FIELDS.map((k) => [k, { filled: 0, dropped: 0 }])),
    superseded: 0,
    stopped: null,
    ms: 0,
    seen: [],
    samples: [],
    actions: [],
  }
  const out = (o: Outcome) => (res.outcomes[o] = (res.outcomes[o] ?? 0) + 1)

  // ─── A ───
  const context = input.context ?? []
  const a = stageA(input.msgs, { minChars: cfg.minChars, used: input.used, seen: input.seen, keepShort: context.length > 0 })
  res.dropped = a.dropped
  res.kept = a.kept.length
  // 본 글 — 단계 A 가 뺀 것(이미 본 것 말고)과 끝까지 처리한 묶음의 글. 시간이 모자라 못 본 묶음은 넣지 않는다
  const keptIds = new Set(a.kept.map((m) => m.id))
  res.seen = input.msgs.filter((m) => !input.seen.has(m.id) && !keptIds.has(m.id)).map((m) => m.id)

  const typeKeys = [recordType.key]
  const secrets = input.secrets.filter((s) => isSecretSignal(s.text))
  const secretText = secrets
    .map((s) => `- ${kstToday(s.at)}${s.task ? ` (업무: ${s.task})` : ""}: ${s.text.replace(/\s+/g, " ").slice(0, 160)}`)
    .join("\n")
  const rules = recordRulesText(secretText)
  const tokens = typeTokens(recordType)
  let remaining = Math.max(0, cfg.dailyProposals - input.todayCreated)
  const madeThisRun: { title: string; date: Date | null; kind: string; proxy: Date | null }[] = []

  const run = async (stage: Stage, prompt: string): Promise<CallOut | null> => {
    res.calls[stage] = (res.calls[stage] ?? 0) + 1
    try {
      const r = await call(stage, prompt)
      res.tokens.input += r.inputTokens
      res.tokens.output += r.outputTokens
      res.costKrw[stage] = (res.costKrw[stage] ?? 0) + r.costKrw
      res.costKrw.total += r.costKrw
      return r
    } catch (err) {
      if (err instanceof StopRun) throw err
      console.error(`[classify] ${stage} 호출 실패`, err)
      return null
    }
  }

  // 앞 맥락이 있으면(글마다 처리) 맥락과 이번 글을 시간 순 한 묶음으로 — 방이 달라도 공지와 대답을 같이 읽게
  const contextIds = new Set(context.map((m) => m.id).filter((id) => !keptIds.has(id)))
  const bs = context.length
    ? a.kept.length
      ? [[...context.filter((m) => contextIds.has(m.id)), ...a.kept].sort((x, y) => x.at.getTime() - y.at.getTime()).slice(-cfg.batchSize)]
      : []
    : batches(a.kept, cfg.batchSize)
  res.batches = bs.length
  try {
    for (const batch of bs) {
      if (opts.deadline && Date.now() > opts.deadline) {
        res.stopped = "시간"
        break
      }
      // 이 묶음은 끝까지 본다 — 실패해도 다시 보내지 않는다(같은 응답이 다시 나올 가능성이 크다)
      for (const m of batch) if (!contextIds.has(m.id)) res.seen.push(m.id)
      // ─── B ───
      const targetNos = batch.flatMap((m, i) => (contextIds.has(m.id) ? [] : [i + 1]))
      const b = await run("pick", pickPrompt([recordType], batch, context.length ? collectPickRule(targetNos) : undefined))
      if (!b) {
        out("call_failed")
        continue
      }
      if (b.finishReason === "MAX_TOKENS") {
        out("truncated")
        continue
      }
      const picked = parsePick(b.text, batch.length, typeKeys)
      if (!picked.ok) {
        out("bad_response")
        continue
      }
      res.pickBad += picked.bad
      res.pickCandidates += picked.candidates.length
      for (const c of picked.candidates) {
        if (context.length && !c.messageNos.some((n) => targetNos.includes(n))) {
          out("context_only")
          continue
        }
        if (c.typeKey === "other") {
          out("other")
          res.samples.push({ outcome: "other", typeKey: "other", title: c.title, reason: c.reason, confidence: c.confidence, quotes: [], droppedFields: [], messageIds: c.messageNos.map((n) => batch[n - 1].id) })
          continue
        }
        await fillRecord(c, batch)
      }
    }
  } catch (err) {
    if (!(err instanceof StopRun)) throw err
    res.stopped = err.message
  }

  async function fillRecord(c: PickCandidate, batch: ClassifyMsg[]) {
    const sample: Sample = { outcome: "call_failed", typeKey: "record", title: c.title, reason: c.reason, confidence: c.confidence, quotes: [], droppedFields: [], messageIds: c.messageNos.map((n) => batch[n - 1].id) }
    res.samples.push(sample)
    const done = (o: Outcome) => {
      sample.outcome = o
      out(o)
    }
    // ─── C ───
    const r = await run("fill", recordFillPrompt({ rules, today: kstToday(now), candidate: c, batch }))
    if (!r) return done("call_failed")
    if (r.finishReason === "MAX_TOKENS") return done("truncated")
    const f = parseRecordFill(r.text)
    if (!f) return done("bad_response")
    sample.grade = f.grade
    sample.reason = f.reason || c.reason
    if (f.grade === "exclude") return done("exclude")

    // 칸마다 인용을 원문에서 찾는다(P7 서버 대조). 못 찾은 칸은 버린다
    const drafts: EvidenceDraft[] = []
    const kept: Partial<Record<(typeof RECORD_FILL_FIELDS)[number], string>> = {}
    let firstAt: Date | null = null
    for (const k of RECORD_FILL_FIELDS) {
      const v = f.fields[k]
      if (!v) continue
      // 종류는 판단값이라 인용이 없어도 받는다(인용이 있으면 근거로 남긴다)
      const msg = v.n !== null ? batch[v.n - 1] : undefined
      const d = msg && v.quote ? messageEvidence(msg, chatVisibility(msg.room), v.quote, k) : null
      if (!d && k !== "kind") {
        res.fields[k].dropped++
        sample.droppedFields.push(k)
        continue
      }
      res.fields[k].filled++
      kept[k] = v.value
      if (d && msg) {
        if (!drafts.some((x) => x.sourceId === d.sourceId && x.spanStart === d.spanStart && x.spanEnd === d.spanEnd)) drafts.push(d)
        if (!firstAt || msg.at < firstAt) firstAt = msg.at
      }
    }
    sample.quotes = drafts.map((d) => (d.quote ?? "").slice(0, 120))
    const kind = (kept.kind ?? "").toUpperCase()
    sample.kind = kind
    if (!kept.title) return done(f.fields.title ? "quote_mismatch" : "missing_field")
    if (!KINDS.has(kind)) return done("missing_field")

    const occurredOn = dateOf(kept.starts_on)
    sample.startsOn = kept.starts_on ?? null
    sample.organizer = kept.organizer ?? null
    // ─── D ─── 같은 사건: 이미 있는 연혁 · 판단한 제안은 건너뛰고, 대기 제안은 새 것으로 묶는다
    const proxy = firstAt ? new Date(`${firstAt.toISOString().slice(0, 10)}T00:00:00Z`) : null
    const me = { title: kept.title, date: occurredOn, kind, proxy }
    if (!opts.relatePool && input.records.some((x) => isSameEvent(me, x))) return done("dup_record")
    if (madeThisRun.some((x) => isSameEvent(me, x))) return done("dup_run")
    let supersede: string[] = []
    let relation: CreateAction["relation"]
    let updateOf: string | null = null
    if (opts.relatePool) {
      // ─── D′ ─── 관계 가리기(C3) — 같음이면 근거만, 고침이면 갈아 끼우기 · 고치기 제안, 새것이면 새 제안
      const targets = c.messageNos.map((n) => batch[n - 1]).filter((m) => !contextIds.has(m.id))
      const text = (targets.length ? targets : c.messageNos.map((n) => batch[n - 1])).map((m) => m.content).join(" / ")
      const cands = rankCandidates({ title: kept.title, date: occurredOn, kind }, opts.relatePool)
      let parsed: ReturnType<typeof parseRelate> = null
      let judged: Pick<NonNullable<Sample["relation"]>, "engine" | "fallback" | "p" | "compare"> = {}
      if (cands.length) {
        const at = (targets[0] ?? batch[c.messageNos[0] - 1]).at
        const fact = { at, task: targets[0]?.task ?? null, text, title: kept.title }
        const gemini = async () => {
          const r = await run("relate", relatePrompt(fact, cands))
          return r && r.finishReason !== "MAX_TOKENS" ? parseRelate(r.text, cands.length) : null
        }
        if (opts.relateJev) {
          const jv = (res.relateJev ??= { calls: 0, fallbacks: 0, costKrw: 0, compared: 0, agreed: 0 })
          let jevParsed: ReturnType<typeof parseRelate> = null
          let jevP: number | undefined
          let fallback: string | undefined
          jv.calls++
          res.calls.relate = (res.calls.relate ?? 0) + 1
          try {
            const j = await opts.relateJev(jevRelateQuestion(fact, cands))
            res.tokens.input += j.inputTokens
            res.tokens.output += j.outputTokens
            res.costKrw.relate = (res.costKrw.relate ?? 0) + j.costKrw
            res.costKrw.total += j.costKrw
            jv.costKrw += j.costKrw
            jevParsed = parseJevRelate(j.choice, cands.length)
            jevP = j.probabilities[j.choice]
            if (!jevParsed) fallback = "답 해석 실패"
          } catch (err) {
            if (err instanceof StopRun) throw err
            fallback = err instanceof JevError ? err.message : "오류"
            console.error("[classify] Jev 관계 가리기 실패 — Gemini 로", fallback)
          }
          if (fallback) {
            jv.fallbacks++
            parsed = await gemini()
            judged = { engine: "gemini", fallback }
          } else {
            parsed = jevParsed
            judged = { engine: "jev", ...(jevP !== undefined ? { p: jevP } : {}) }
            if (opts.mode === "dry") {
              const g = await gemini()
              const same = sameVerdict(jevParsed, g)
              jv.compared++
              if (same) jv.agreed++
              judged.compare = {
                jev: { rel: jevParsed?.rel ?? null, item: jevParsed?.item ?? null, ...(jevP !== undefined ? { p: jevP } : {}) },
                gemini: { rel: g?.rel ?? null, item: g?.item ?? null },
                same,
              }
            }
          }
        } else {
          parsed = await gemini()
          judged = { engine: "gemini" }
        }
      }
      const d = decideRelation(parsed, cands, { text, date: occurredOn })
      sample.relation = { rel: d.rel, why: d.why, target: d.target?.ref ?? null, candidates: cands.length, ...judged }
      if (d.rel === "same" && d.target) {
        ;(res.links ??= []).push({ typeKey: "record", target: d.target.ref, title: kept.title, evidence: drafts })
        return done(opts.mode === "on" ? "linked" : "would_link")
      }
      relation = { rel: d.rel, target: d.target?.ref ?? null }
      if (d.rel === "fix" && d.target) {
        const t = d.target.ref
        if (t.kind === "record") updateOf = t.id
        else if (t.status === "pending") supersede = [t.id]
        else relation.note = "전에 판단한 제안과 비슷함"
      }
    } else {
      const same = input.proposals.filter((p) => isSameEvent(me, p))
      if (same.some((p) => p.status !== "pending" || p.id === null)) return done("dup_decided")
      supersede = same.map((p) => p.id!).filter(Boolean)
    }
    sample.supersede = supersede.length

    const secret = f.confidential ? null : confidentialFromSignals({ title: kept.title, organizer: kept.organizer ?? null, tasks: batch.filter((m) => m.task).map((m) => m.task!) }, secrets)
    const fields: ProposalFields = {
      kind: kind as RecordKind,
      grade: f.grade === "major" ? "MAJOR" : "GENERAL",
      confidential: f.confidential || secret !== null,
      title: kept.title.slice(0, 300),
      occurredOn,
      periodRaw: kept.period_raw?.slice(0, 100) ?? null,
      organizer: kept.organizer?.slice(0, 200) ?? null,
    }
    sample.confidential = fields.confidential
    // ─── E ─── 공개 범위 = 근거 합. 연혁 유형보다 좁으면 needsWiden(늘 사람이 본다)
    const visibility = evidenceVisibility(drafts)
    sample.visibility = visibility
    sample.needsWiden = needsWidenOf(visibility, tokens)

    if (remaining <= 0) return done("capped")
    remaining--
    madeThisRun.push(me)
    const reason = `${f.reason || c.reason}${secret ? ` · 대외비 신호: ${secret.text.replace(/\s+/g, " ").slice(0, 60)}` : ""}${relation?.note ? ` · ${relation.note}` : ""}`.slice(0, 300)
    if (updateOf) {
      ;(res.updates ??= []).push({ typeKey: "record", objectId: updateOf, fields, payload: payloadOf(fields), title: fields.title, reason, confidence: c.confidence, evidence: drafts })
      return done(opts.mode === "on" ? "updated" : "would_update")
    }
    res.superseded += supersede.length
    res.actions.push({
      typeKey: "record",
      fields,
      payload: payloadOf(fields),
      title: fields.title,
      reason,
      confidence: c.confidence,
      evidence: drafts,
      supersede,
      ...(relation ? { relation } : {}),
    })
    done(opts.mode === "on" ? "created" : "would_create")
  }

  res.costKrw = { pick: round(res.costKrw.pick), fill: round(res.costKrw.fill), ...(res.costKrw.relate !== undefined ? { relate: round(res.costKrw.relate) } : {}), total: round(res.costKrw.total) }
  if (res.relateJev) res.relateJev.costKrw = round(res.relateJev.costKrw)
  res.ms = Date.now() - t0
  return res
}

const round = (n: number) => Math.round(n * 1000) / 1000
