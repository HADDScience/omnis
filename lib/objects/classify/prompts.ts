// 단계 B(유형 고르기) · C(칸 채우기)의 프롬프트와 응답 해석. 순수(prisma 없음).
// B 는 앞부분(지시 · 유형 목록)을 고정해 암묵 캐시를 탄다 — 바뀌는 대화는 맨 끝에 둔다.
import type { TypeDef } from "../define"
import type { ClassifyMsg } from "./filter"

const kst = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ")

export function messageLines(msgs: readonly ClassifyMsg[]): string {
  return msgs
    .map((m, i) => `[${i + 1}] ${kst(m.at)} ${m.author}${m.task ? ` (업무: ${m.task})` : ""}: ${m.content.replace(/\s+/g, " ").slice(0, 600)}`)
    .join("\n")
}

// ─── 단계 B ──────────────────────────────────────────────────────

export function pickPrefix(types: readonly TypeDef[]): string {
  const list = types
    .map((t) => `- ${t.key} (${t.label}): ${t.llmDescription}${t.examples?.[0] ? ` 예: 「${t.examples[0].text}」` : ""}`)
    .join("\n")
  return `당신은 HADD Science 의 사내 대화에서 회사 기록으로 남길 새 정보를 찾습니다.
아래 대화 묶음을 읽고, 아래 유형 중 하나로 남길 만한 **새 사실**이 있으면 후보로 적으세요.

## 유형
${list}
- other: 회사 기록으로 남길 만한 사실이지만 위 유형이 아닌 것(새 유형을 만들 근거로 건수만 센다)

## 규칙
- 실제로 일어났거나 확정된 사실만. 계획 · 짐작 · 질문 · 인사는 아니다. 남길 것이 없으면 빈 배열.
- 같은 사실은 후보 하나로. 여러 글에 걸쳐 있으면 messageIds 에 모두.
- reason 을 먼저 쓰세요 — 왜 이 유형의 새 사실인지 한 줄.
- messageIds 는 아래 대화의 번호([n])만. 없는 번호를 쓰지 마세요.
- title 은 기록 한 줄(예: 「경기도경제과학진흥원 2026 바이오 기술사업화 지원사업 선정」).
- confidence 는 0~1.

반드시 JSON 만:
{"candidates": [{"reason": "한 줄", "typeKey": "${types[0]?.key ?? "record"}|other", "op": "create", "targetHint": null, "messageIds": [3], "title": "…", "confidence": 0.0}]}

## 대화
`
}

/**
 * extra — 글마다 처리(C2)에서만 붙이는 지시. 고정 앞부분 뒤 · 대화 앞에 넣는다. 없으면 새벽 분류의 프롬프트와 한 글자도 다르지 않다.
 */
export const pickPrompt = (types: readonly TypeDef[], batch: readonly ClassifyMsg[], extra?: string) => {
  const prefix = pickPrefix(types)
  if (!extra) return prefix + messageLines(batch)
  return prefix.replace(/\n## 대화\n$/, `\n${extra}\n\n## 대화\n`) + messageLines(batch)
}

/**
 * 앞 일정의 결과를 알리는 글 — 「미선정」 「완료」 「결과 발표」 처럼 앞에 잡힌 일정 · 신청의 끝을 알린다.
 * 이런 글은 앞 사실을 고치는 것(고침)이 아니라 결과라는 새 사실이다. 사실 뽑기(C2) 지시문에 넣고,
 * 관계 가리기(C3)는 이 함수로 「고침」 판정을 「새것」 으로 돌린다(실제 14일 재현 보고서 2026-12-04 §5).
 */
const RESULT_WORDS = /(미선정|불합격|탈락|최종\s*선정|선정\s*(되었|됐|결과)|합격|수상|완료|마쳤|끝났|종료|결과\s*(발표|공지|안내|나왔|가\s*나왔)|발표\s*(했|하였|되었|됐)|참석\s*(했|하였)|다녀왔)/

export function isResultNotice(text: string): boolean {
  return RESULT_WORDS.test(text.normalize("NFC").replace(/\s+/g, " "))
}

/** 글마다 처리(C2)의 사실 뽑기 지시 — 이번 글 · 앞 맥락 · 결과 규칙 */
export function collectPickRule(targetNos: readonly number[]): string {
  return `## 이번 글
- 이번에 처리할 글은 ${targetNos.map((n) => `[${n}]`).join(" · ")} 입니다. 나머지 글은 앞 맥락입니다(최근 2일의 같은 방 글 · 전사방 공지 · 같은 업무 글).
- 이번 글이 들어 있는 사실만 후보로 적으세요. messageIds 에 이번 글 번호를 꼭 넣고, 함께 읽어야 하는 앞 글 번호도 넣으세요.
- 공지 · 안내(계획)와 그에 대한 짧은 대답(「참석하겠습니다」 「도착했습니다」)이 나뉘어 있으면 함께 읽고, 대답이 그 일을 확정하면 사실로 적으세요.
- 앞 일정의 결과를 알리는 글(「미선정」 「완료」 「결과 발표」 처럼)은 앞 사실을 고치는 글이 아닙니다. 결과라는 새 사실로 적으세요.`
}

export interface PickCandidate {
  reason: string
  typeKey: string
  op: "create" | "update"
  targetHint: string | null
  /** 묶음 안 번호(1부터) — 묶음에 있는 것만 남긴다 */
  messageNos: number[]
  title: string
  confidence: number
}

const jsonOf = (raw: string): unknown => {
  const m = raw.match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    return JSON.parse(m[0])
  } catch {
    return null
  }
}

/** B 응답 → 후보. 형식이 틀린 후보 · 묶음에 없는 번호만 가진 후보는 bad 로 센다 */
export function parsePick(raw: string, batchSize: number, typeKeys: readonly string[]): { ok: boolean; candidates: PickCandidate[]; bad: number } {
  const j = jsonOf(raw) as { candidates?: unknown } | null
  if (!j || !Array.isArray(j.candidates)) return { ok: false, candidates: [], bad: 0 }
  const out: PickCandidate[] = []
  let bad = 0
  for (const c of j.candidates as Record<string, unknown>[]) {
    const typeKey = typeof c?.typeKey === "string" ? c.typeKey.trim() : ""
    if (typeKey === "none") continue
    const nos = [...new Set((Array.isArray(c?.messageIds) ? c.messageIds : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= batchSize))]
    const title = typeof c?.title === "string" ? c.title.trim().slice(0, 300) : ""
    if ((typeKey !== "other" && !typeKeys.includes(typeKey)) || nos.length === 0 || !title) {
      bad++
      continue
    }
    out.push({
      reason: typeof c.reason === "string" ? c.reason.trim().slice(0, 300) : "",
      typeKey,
      op: c.op === "update" ? "update" : "create",
      targetHint: typeof c.targetHint === "string" && c.targetHint.trim() ? c.targetHint.trim().slice(0, 200) : null,
      messageNos: nos,
      title,
      confidence: Math.min(1, Math.max(0, Number(c.confidence) || 0)),
    })
  }
  return { ok: true, candidates: out, bad }
}

// ─── 단계 C (record) ─────────────────────────────────────────────

/** 칸 하나 — 값 · 근거 글 번호 · 그 글에서 글자 그대로 옮긴 구절 */
export interface FieldValue {
  value: string
  n: number | null
  quote: string | null
}

export interface RecordFill {
  grade: "major" | "general" | "exclude"
  confidential: boolean
  reason: string
  fields: Partial<Record<"title" | "kind" | "organizer" | "starts_on" | "period_raw", FieldValue>>
}

export const RECORD_FILL_FIELDS = ["title", "kind", "organizer", "starts_on", "period_raw"] as const

export function recordFillPrompt(opts: { rules: string; today: string; candidate: PickCandidate; batch: readonly ClassifyMsg[] }): string {
  const { candidate: c } = opts
  return `당신은 HADD Science 의 회사 연혁을 관리합니다. 아래 대화에서 찾은 연혁 후보 하나의 칸을 채우세요.
오늘은 ${opts.today} 입니다.

${opts.rules}
## 후보
- 제목(초안): ${c.title}
- 까닭: ${c.reason}
- 근거 대화 번호: ${c.messageNos.join(", ")}

## 대화
${messageLines(opts.batch)}

## 칸
- title: 연혁 한 줄 — 「기관 + 사건」. value 는 다듬어 써도 되지만 quote 는 그 사건을 말한 구절 그대로.
- kind: 위 종류(kind) 키 하나(대문자).
- organizer: 주관 기관. 대화에 없으면 null.
- starts_on: 사건이 일어난 날(YYYY-MM-DD). 대화한 날이 아니다. 대화에 날짜 근거가 없으면 null.
- period_raw: 기간 원문(예: 2026.12.02~12.05). 없으면 null.
- 칸마다 n(근거 대화 번호)과 quote(그 대화에서 **글자 그대로** 옮긴 구절, 80자 이내)를 함께. 바꿔 쓴 구절은 버려진다.
- grade 는 위 등급 규칙(MAJOR → major, GENERAL → general, EXCLUDE → exclude). 연혁이 아니면 exclude.

반드시 JSON 만:
{"grade": "major|general|exclude", "confidential": false, "reason": "한 줄", "fields": {"title": {"value": "…", "n": 3, "quote": "…"}, "kind": {"value": "GRANT", "n": 3, "quote": "…"}, "organizer": null, "starts_on": {"value": "YYYY-MM-DD", "n": 3, "quote": "…"}, "period_raw": null}}`
}

export function parseRecordFill(raw: string): RecordFill | null {
  const j = jsonOf(raw) as Record<string, unknown> | null
  if (!j) return null
  const g = String(j.grade ?? "").toLowerCase()
  const grade = g === "major" || g === "general" || g === "exclude" ? g : null
  if (!grade) return null
  const fields: RecordFill["fields"] = {}
  const src = (j.fields ?? {}) as Record<string, unknown>
  for (const k of RECORD_FILL_FIELDS) {
    const f = src[k] as Record<string, unknown> | null | undefined
    if (!f || typeof f !== "object") continue
    const value = typeof f.value === "string" ? f.value.trim() : typeof f.value === "number" ? String(f.value) : ""
    if (!value) continue
    const n = Number(f.n)
    fields[k] = { value: value.slice(0, 300), n: Number.isInteger(n) ? n : null, quote: typeof f.quote === "string" && f.quote.trim() ? f.quote.trim() : null }
  }
  return { grade, confidential: j.confidential === true, reason: typeof j.reason === "string" ? j.reason.slice(0, 300) : "", fields }
}
