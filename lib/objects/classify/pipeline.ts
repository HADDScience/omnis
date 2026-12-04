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

export type Stage = "pick" | "fill"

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
}

export interface RunResult {
  mode: ClassifyMode
  since: string
  until: string
  messages: number
  dropped: Record<DropReason, number>
  kept: number
  batches: number
  calls: { pick: number; fill: number }
  tokens: { input: number; output: number }
  costKrw: { pick: number; fill: number; total: number }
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
}

const KINDS = new Set<string>(RECORD_KINDS)
const kstToday = (now: Date) => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10)

export async function classify(
  input: ClassifyInput,
  cfg: ClassifyConfig,
  call: Caller,
  /** deadline(ms epoch) — 넘으면 남은 묶음을 다음 실행으로 넘긴다(본 글에 넣지 않는다) */
  opts: { mode: ClassifyMode; now?: Date; deadline?: number }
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
    res.calls[stage]++
    try {
      const r = await call(stage, prompt)
      res.tokens.input += r.inputTokens
      res.tokens.output += r.outputTokens
      res.costKrw[stage] += r.costKrw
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
    if (input.records.some((x) => isSameEvent(me, x))) return done("dup_record")
    if (madeThisRun.some((x) => isSameEvent(me, x))) return done("dup_run")
    const same = input.proposals.filter((p) => isSameEvent(me, p))
    if (same.some((p) => p.status !== "pending" || p.id === null)) return done("dup_decided")
    const supersede = same.map((p) => p.id!).filter(Boolean)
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
    res.superseded += supersede.length
    res.actions.push({
      typeKey: "record",
      fields,
      payload: payloadOf(fields),
      title: fields.title,
      reason: `${f.reason || c.reason}${secret ? ` · 대외비 신호: ${secret.text.replace(/\s+/g, " ").slice(0, 60)}` : ""}`.slice(0, 300),
      confidence: c.confidence,
      evidence: drafts,
      supersede,
    })
    done(opts.mode === "on" ? "created" : "would_create")
  }

  res.costKrw = { pick: round(res.costKrw.pick), fill: round(res.costKrw.fill), total: round(res.costKrw.total) }
  res.ms = Date.now() - t0
  return res
}

const round = (n: number) => Math.round(n * 1000) / 1000
