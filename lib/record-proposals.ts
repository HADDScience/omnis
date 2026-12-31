// 연혁 제안 — 채팅 · 업무에서 회사 연혁 후보를 찾아 사람에게 올린다.
//
// 흐름: 대화 → Gemini 가 후보 추출(종류 · 등급 · 대외비 · 근거 인용) → 서버가 인용을 원문에서 찾는다 → 기존 연혁 · 제안과
// 날짜 ±7일 + 제목으로 대조 → 옴니스 코어 Proposal(typeKey record) + Evidence → 사람이 채택 · 수정 · 제외 → CompanyRecord.
// 통합 목록 · 판단은 lib/objects/proposals.ts(화면 /proposals · 도구 list_proposals · decide_proposal)가 이 모듈을 부른다.
//
// 원안 그대로 채택한 비율이 종류 × 등급별로 쌓이고, 기준을 넘은 유형만 자동 등록으로 넘어간다.
// 「주요」 등급과 대외비는 정확도와 관계없이 계속 사람이 확인한다 — 외부로 나가는 자료가 여기서 갈린다.
//
// 배경: mydocs/plans/2026-09-30-record-proposals-and-card-categories.md · 옴니스 코어 P7(mydocs/plans/2026-11-27-ontology-phase1.md §5)
import { prisma } from "@/lib/db"
import { NOT_FORWARDED_WHERE, PUBLIC_MESSAGE_WHERE } from "@/lib/chat-rooms"
import { callGemini } from "@/lib/ai"
import { writeActivity } from "@/lib/api"
import { recordData, recordDedupeKey } from "@/lib/company-edit"
import { CompanyRecordSchema, RECORD_KINDS, RECORD_KIND_LABEL } from "@/lib/schemas/company"
import type { RecordGrade, RecordKind } from "@/generated/prisma/client"
import { recordType } from "@/lib/objects/types/record"
import { dateOf, fieldsOf, payloadOf, type ProposalFields, type RecordPayload } from "@/lib/record-payload"
import { canAutoApply as coreCanAutoApply, groupKeyOf, groupStats, groupValues, type Decision as CoreDecision } from "@/lib/objects/auto-apply"
import { chatVisibility, messageEvidence, wholeSourceEvidence, type EvidenceDraft } from "@/lib/objects/evidence"
import { createProposal, findProposal, loadGroupStats, markDecided, migratedLegacyIds, setActor } from "@/lib/objects/proposal-store"
import { editRecord } from "@/lib/objects/collect/record-edit"

// ─── 기준 ────────────────────────────────────────────────────────

/** 자동 등록 기준 — 유형 정의(lib/objects/types/record.ts autoApply)가 정본이다. 종류 × 등급별 20건 · 90% · 연속 3건 */
export const RECORD_RULE = recordType.autoApply!
export const AUTO_MIN_DECIDED = RECORD_RULE.minDecided
export const AUTO_MIN_RATE = RECORD_RULE.minRate
export const AUTO_STREAK = RECORD_RULE.streak
/** 같은 사건으로 보는 날짜 폭 */
export const DUP_WINDOW_DAYS = 7

const DAY_MS = 86_400_000
const CONFIDENTIAL_PREFIX = "[내부용·대외비] "
const CONFIDENTIAL_NOTE = "외부 자료 사용 금지"

// ─── 같은 사건인가 (결정적 — scripts/verify-record-proposals.ts 가 잰다) ──

/** 제목에서 비교에 쓸 글자만 남긴다. 괄호 · 기호 · 「대외비」 접두어를 뗀다 */
export function normalizeTitle(s: string): string {
  return s
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[()（）「」『』<>《》·・,.:;!?'"“”‘’\-_/]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

/** 글자 두 개씩 묶음. 한국어는 띄어쓰기가 들쭉날쭉해 낱말보다 이쪽이 잘 맞는다 */
function bigrams(s: string): Set<string> {
  const t = normalizeTitle(s).replace(/\s/g, "")
  const out = new Set<string>()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  return out
}

/** 두 제목의 겹침 (0~1, Jaccard) */
export function titleSimilarity(a: string, b: string): number {
  const A = bigrams(a)
  const B = bigrams(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  return inter / (A.size + B.size - inter)
}

/** 날짜가 멀어도 같은 사건으로 보는 폭 — 협약일 · 시상일 · 기사일처럼 한 사건에 날짜가 여럿이다 */
export const DUP_WIDE_DAYS = 45

/**
 * 같은 사건인가.
 * - ±7일: 같은 종류면 제목 겹침 0.2, 종류가 다르거나 모르면 0.3
 * - ±45일: 같은 종류이고 제목이 0.45 이상 겹칠 때 (같은 수상의 발표일 · 시상일 같은 경우)
 * - 날짜를 모르면 근거 대화 날짜(proxy)로 대신 잰다. 그것도 없으면 제목만으로 엄하게(0.6)
 *
 * 기준은 6개월치 실측(2026-10-06)의 중복 · 비중복 쌍에서 잡았다 — scripts/verify-record-proposals.ts
 */
export function isSameEvent(
  a: { title: string; date: Date | null; kind?: string | null; proxy?: Date | null },
  b: { title: string; date: Date | null; kind?: string | null; proxy?: Date | null }
): boolean {
  const sim = titleSimilarity(a.title, b.title)
  const da = a.date ?? a.proxy ?? null
  const db = b.date ?? b.proxy ?? null
  if (!da || !db) return sim >= 0.6
  const days = Math.abs(da.getTime() - db.getTime()) / DAY_MS
  const sameKind = !!a.kind && a.kind === b.kind
  if (days <= DUP_WINDOW_DAYS) return sim >= (sameKind ? 0.2 : 0.3)
  if (days <= DUP_WIDE_DAYS) return sameKind && sim >= 0.45
  return false
}

// ─── 대외비 신호 (결정적) ─────────────────────────────────────────

/**
 * 비밀 표시. 「비밀번호」 「영업비밀」 같은 말은 사건의 공개 여부가 아니다.
 * 연혁을 정리하는 대화(「연혁 업데이트 … [내부용·대외비]」)도 뺀다 — 여러 사건을 한꺼번에 적어
 * 그 안의 한 건에 붙은 대외비가 나머지에 번진다(실측 2026-10-06: 홈페이지 오픈 · 인턴십 협약이 대외비로 잡혔다).
 */
const SECRET_RE = /(대외비|아직\s*비밀|비밀로|비공개|공개\s*(하지|금지|x|X|안\s*됨)|외부에\s*(말|알리)|보안\s*유지)/
const SECRET_NOT_RE = /(비밀번호|영업비밀|대외비\s*자료|연혁)/

export function isSecretSignal(text: string): boolean {
  return SECRET_RE.test(text) && !SECRET_NOT_RE.test(text)
}

/** 사건을 가리키는 고유한 낱말. 일반명사(협약 · 참석 · 준비 …)는 뺀다 — 이것끼리 겹쳐서는 같은 사안이 아니다 */
const GENERIC = new Set(
  "업무협약 협약 체결 준비 방문 화면 서류 참석 참가 행사 사업 지원사업 과제 발표 회의 미팅 하드사이언스 회사 연혁 대표 기념 관련 진행 확정 선정 수상 등록 출원 운영 부스 교육 세미나 포럼 2025 2026 2027 mou".split(" ")
)
export function distinctiveTokens(...texts: string[]): string[] {
  const out = new Set<string>()
  for (const t of texts)
    for (const w of normalizeTitle(t).split(" "))
      if (w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w)) out.add(w)
  return [...out]
}

/**
 * 근처 대화에 이 사건을 가리키는 비밀 표시가 있나. 비밀 표시는 사건 당일이 아니라 며칠 앞서 나오는 일이 많다
 * (인비트로큐 MOU: 8/14 「아직비밀」 → 8/18 협약). 그래서 하루치 묶음만 보는 모델이 놓친다.
 */
export function confidentialFromSignals(
  candidate: { title: string; organizer?: string | null; tasks: string[] },
  signals: { text: string; task: string | null }[]
): { text: string } | null {
  const keys = distinctiveTokens(candidate.title, candidate.organizer ?? "", ...candidate.tasks)
  if (keys.length === 0) return null
  for (const s of signals) {
    const hay = normalizeTitle(`${s.task ?? ""} ${s.text}`)
    if (keys.some((k) => hay.includes(k))) return s
  }
  return null
}

// ─── 제안 값 (옴니스 코어 칸 키) ───────────────────────────────────

// 값 바꾸기(payloadOf · fieldsOf)는 prisma 없이 시험 · 이전 스크립트가 쓰게 lib/record-payload.ts 에 둔다
export { fieldsOf, payloadOf, type ProposalFields, type RecordPayload } from "@/lib/record-payload"

// ─── 정확도 · 자동 전환 (계산은 lib/objects/auto-apply.ts) ───────────

export interface TypeStats {
  kind: RecordKind
  grade: RecordGrade
  /** 사람이 판단한 건수 (채택 · 수정 채택 · 제외 · 자동 등록을 되돌림) */
  decided: number
  /** 그중 원안 그대로 채택 */
  matched: number
  rate: number | null
  /** 가장 최근부터 연달아 원안 그대로 채택한 건수 */
  streak: number
  /** 자동 등록 중인가 */
  auto: boolean
}

/** 옛 모양의 판단 한 건(scripts/verify-record-proposals.ts · 시험이 쓴다) */
export interface Decision {
  kind: RecordKind
  grade: RecordGrade
  status: "PENDING" | "ACCEPTED" | "REJECTED" | "AUTO_APPLIED" | "SUPERSEDED"
  edited: boolean
  revertedAt: Date | null
  decidedAt: Date | null
}

const groupOf = (kind: RecordKind, grade: RecordGrade) =>
  groupKeyOf(RECORD_RULE, payloadOf({ kind, grade, confidential: false, title: "", occurredOn: null, periodRaw: null, organizer: null }) as unknown as Record<string, unknown>)

/** 옛 typeStats 와 같은 결과를 옴니스 코어 계산(groupStats)으로 낸다 */
export function typeStats(decisions: Decision[]): TypeStats[] {
  const core: CoreDecision[] = decisions.map((d) => ({
    group: groupOf(d.kind, d.grade),
    status: d.status.toLowerCase() as CoreDecision["status"],
    edited: d.edited,
    revertedAt: d.revertedAt,
    decidedAt: d.decidedAt,
  }))
  return groupStats(core, RECORD_RULE).map((s) => {
    const f = fieldsOf(groupValues(s.group))
    return { kind: f.kind, grade: f.grade, decided: s.decided, matched: s.matched, rate: s.rate, streak: s.streak, auto: s.auto }
  })
}

/** 이 제안을 사람 확인 없이 등록해도 되나(옛 모양). 주요 등급 · 대외비는 언제나 사람이 본다 */
export function canAutoApply(p: { kind: RecordKind; grade: RecordGrade; confidential: boolean }, stats: TypeStats[]): boolean {
  const payload = payloadOf({ ...p, title: "", occurredOn: null, periodRaw: null, organizer: null }) as unknown as Record<string, unknown>
  const core = stats.map((s) => ({ group: groupOf(s.kind, s.grade), values: groupValues(groupOf(s.kind, s.grade)), decided: s.decided, matched: s.matched, rate: s.rate, streak: s.streak, auto: s.auto, needMore: 0 }))
  return coreCanAutoApply(RECORD_RULE, { payload, needsWiden: false }, core)
}

/** 옛 표에 남은 판단(옮기지 않은 것) — 정확도에 더한다 */
async function legacyDecisions(): Promise<CoreDecision[]> {
  const [rows, moved] = await Promise.all([
    prisma.recordProposal.findMany({
      where: { status: { in: ["ACCEPTED", "REJECTED", "AUTO_APPLIED"] } },
      select: { id: true, kind: true, grade: true, confidential: true, status: true, edited: true, revertedAt: true, decidedAt: true },
    }),
    migratedLegacyIds("record"),
  ])
  return rows
    .filter((r) => !moved.has(r.id))
    .map((r) => ({
      group: groupOf(r.kind, r.grade),
      status: r.status.toLowerCase() as CoreDecision["status"],
      edited: r.edited,
      revertedAt: r.revertedAt,
      decidedAt: r.decidedAt,
    }))
}

export async function loadTypeStats(): Promise<TypeStats[]> {
  const stats = await loadGroupStats("record", RECORD_RULE, legacyDecisions)
  return stats.map((s) => {
    const v = groupValues(s.group)
    const f = fieldsOf({ kind: v.kind, grade: v.grade })
    return { kind: f.kind, grade: f.grade, decided: s.decided, matched: s.matched, rate: s.rate, streak: s.streak, auto: s.auto }
  })
}

/** 이 제안을 사람 확인 없이 등록해도 되나. 주요 등급 · 대외비 · 근거가 좁은 것은 언제나 사람이 본다 */
export async function autoApplicable(payload: RecordPayload, needsWiden: boolean): Promise<boolean> {
  const stats = await loadGroupStats("record", RECORD_RULE, legacyDecisions)
  return coreCanAutoApply(RECORD_RULE, { payload: payload as unknown as Record<string, unknown>, needsWiden }, stats)
}

// ─── 제안 → 연혁 한 줄 (결정적) ───────────────────────────────────


/** 연혁 표에 넣을 값. 대외비면 제목 접두어 · 비고 · 공개범위를 함께 단다 */
export function recordInputFrom(p: ProposalFields, opts: { auto: boolean; today?: Date }) {
  const today = opts.today ?? new Date()
  const title = p.confidential && !p.title.startsWith("[내부용") ? `${CONFIDENTIAL_PREFIX}${p.title}` : p.title
  const notes = [
    "Omnis 연혁 제안에서 등록",
    opts.auto ? "자동 등록 — 사후 검토 대상" : null,
    p.confidential ? CONFIDENTIAL_NOTE : null,
  ].filter(Boolean)
  return {
    kind: p.kind,
    title,
    organizer: p.organizer,
    startsOn: p.occurredOn ? p.occurredOn.toISOString().slice(0, 10) : null,
    endsOn: null,
    periodRaw: p.periodRaw,
    status: p.occurredOn && p.occurredOn.getTime() > today.getTime() ? "계획" : "완료",
    note: notes.join(" · "),
    // 엑셀 원문 분류 칸 — 「주요」는 기업현황카드 후보라는 뜻으로 그대로 쓴다
    category: p.grade === "MAJOR" ? "주요" : null,
    visibility: p.confidential ? ("INTERNAL" as const) : ("PUBLIC" as const),
  }
}

// ─── 추출 (Gemini) ───────────────────────────────────────────────

export interface Msg {
  id: string
  at: Date
  author: string
  content: string
  task: string | null
  /** 글이 있는 방 — 없으면 전사방(근거의 공개 범위) */
  room?: { id: string; kind: string } | null
}

interface RawCandidate {
  kind?: string
  grade?: string
  confidential?: boolean
  title?: string
  date?: string | null
  period?: string | null
  organizer?: string | null
  /** 근거 — 대화 번호, 또는 번호와 그 대화에서 글자 그대로 옮긴 구절 */
  evidence?: (number | { n?: number; quote?: string })[]
  reason?: string
  confidence?: number
}

const kst = (d: Date) => d.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)

/** 연혁 종류 · 등급 · 대외비 규칙 — 옛 추출 프롬프트와 옴니스 코어 분류(lib/objects/classify, 단계 C)가 같은 글을 쓴다 */
export function recordRulesText(secrets = ""): string {
  return `## 종류 (kind)
${RECORD_KINDS.map((k) => `- ${k}: ${RECORD_KIND_LABEL[k]}`).join("\n")}
(GRANT 지원사업 선정 · AWARD 수상 · EXHIBITION 학회·전시·부스 · FORUM 포럼·세미나·웨비나 참석/발표 · EDUCATION 교육 수강 · NETWORKING 네트워킹·교류회·멘토 위촉 · INTERNAL 내부행사·입주·현장점검·실사 · MILESTONE 협약/MOU·인증·기관 위촉·설립 같은 주요 사건)

## 등급 (grade)
- MAJOR 주요: 외부에 내세울 **기관 확정 성과** — 선정 · 수상 · 협약/MOU · 인증 · 기관 위촉
- GENERAL 일반: 상세 연혁에만. 다음은 **포함**한다
  - 행사 · 학회 · 세미나 · 웨비나 · 교류회 참석, 부스 운영, 발표, 현장점검 · 실사
  - 직원이 업무로 외부 교육을 수강 · 이수한 것
  - 기관이 회사 대표 · 직원을 멘토 · 위원 · 심사위원으로 위촉 · 확정한 것 (대표 자격의 대외 활동)
  - 참가가 확정된(신청 완료 · 등록 완료) 앞날의 전시 · 행사 — date 는 행사 날짜
- EXCLUDE 제외: 다음은 연혁이 아니다
  - 회사와 관계없는 사적 활동 (개인 봉사 · 친분으로 하는 멘토링 등)
  - 비공개 영업 미팅 (특정 기업 방문 · 줌 미팅 · 고객 상담)
  - 결과가 없는 지원사업 「신청」 (선정 전까지는 연혁이 아니다 — 선정되면 그때 GRANT)
  - 특허 · 상표 출원 · 등록 (지식재산권 표가 정본이라 연혁에 두지 않는다)
  - 확정되지 않은 계획, 내부 업무 처리 (서류 작성 · 견적 · 발주 · 사전 준비)

## 대외비 (confidential)
대화에 「비밀」「대외비」「아직 공개 X」「외부에 말하지 말 것」 같은 말이 그 사건에 걸려 있으면 true.
${secrets ? `최근 대화에 이런 비밀 표시가 있었다 — 같은 상대 · 같은 사안이면 true:\n${secrets}\n` : ""}
`
}

export function extractionPrompt(msgs: Msg[], context: string, existing: string, secrets = ""): string {
  const lines = msgs.map((m, i) => `[${i + 1}] ${kst(m.at)} ${m.author}${m.task ? ` (업무: ${m.task})` : ""}: ${m.content.slice(0, 600)}`)
  return `당신은 HADD Science 의 회사 연혁을 관리합니다. 아래 사내 대화에서 **회사 연혁에 남길 사건**을 찾으세요.
오늘은 ${kst(new Date()).slice(0, 10)} 입니다. ${context}

${recordRulesText(secrets)}## 이미 있는 연혁 (같은 사건이면 내지 마세요)
${existing || "(없음)"}

## 대화
${lines.join("\n")}

규칙:
- 대화에 **실제로 일어났거나 확정된** 사건만. 짐작하지 마세요. 없으면 빈 배열.
- 같은 사안에 말이 바뀌었으면 날짜가 늦은 말을 따릅니다.
- date 는 사건이 일어난 날(YYYY-MM-DD). 대화한 날이 아닙니다. 모르면 null. 기간이면 period 에 원문(예: 2026.12.02~12.05)도 적습니다.
- title 은 연혁 한 줄로 — 「기관 + 사건」 (예: 「경기도경제과학진흥원 2026 바이오 기술사업화 지원사업 선정」).
- evidence 는 근거가 된 대화 번호(n)와 그 대화에서 **글자 그대로** 옮긴 구절(quote, 80자 이내). 반드시 1개 이상. 구절을 바꿔 쓰면 근거로 쓰지 않습니다.
- EXCLUDE 도 적으세요 — 왜 뺐는지 reason 에 한 줄.

반드시 JSON 만:
{"candidates": [{"kind": "AWARD", "grade": "MAJOR|GENERAL|EXCLUDE", "confidential": false, "title": "…", "date": "YYYY-MM-DD", "period": null, "organizer": "주관 기관", "evidence": [{"n": 3, "quote": "그 대화의 구절 그대로"}], "reason": "한 줄", "confidence": 0.0~1.0}]}`
}

export async function existingNearby(msgs: Msg[]): Promise<{ title: string; date: Date | null; kind: string }[]> {
  const first = msgs[0]?.at ?? new Date()
  const last = msgs.at(-1)?.at ?? new Date()
  // 사건 날짜는 대화 날짜와 다를 수 있다(지난 수상을 오늘 이야기한다) — 넉넉히 1년 앞뒤를 본다
  const rows = await prisma.companyRecord.findMany({
    where: {
      OR: [
        { startsOn: { gte: new Date(first.getTime() - 365 * DAY_MS), lte: new Date(last.getTime() + 365 * DAY_MS) } },
        { startsOn: null },
      ],
    },
    select: { title: true, startsOn: true, kind: true },
  })
  return rows.map((r) => ({ title: r.title, date: r.startsOn, kind: r.kind }))
}

/** 옛 제안의 근거 대화 날짜 — 날짜 없는 후보끼리 비교할 때 쓴다(만든 시각은 크론이 돈 시각이라 쓸모없다) */
function proxyOf(refs: unknown): Date | null {
  const at = Array.isArray(refs) ? (refs as { at?: string }[]).find((r) => typeof r?.at === "string")?.at : undefined
  return at ? new Date(`${at}T00:00:00Z`) : null
}

export interface KnownProposal {
  title: string
  date: Date | null
  kind: RecordKind
  /** 근거 대화 날짜 */
  proxy: Date | null
}

/**
 * 이미 올린(대기 · 채택 · 거절 · 자동 등록) 연혁 제안 — 같은 사건을 다시 올리지 않게 대조한다.
 * 새 표 + 옛 표(옮기지 않은 것). 근거 대화 날짜는 메시지 근거 중 가장 이른 글의 날짜다.
 */
export async function knownProposals(): Promise<KnownProposal[]> {
  const [rows, legacy, moved] = await Promise.all([
    prisma.proposal.findMany({
      where: { typeKey: "record", status: { in: ["pending", "accepted", "rejected", "auto_applied"] } },
      select: { payload: true, evidence: { where: { sourceKind: "chat_message" }, select: { sourceId: true } } },
    }),
    prisma.recordProposal.findMany({
      where: { status: { in: ["PENDING", "ACCEPTED", "REJECTED", "AUTO_APPLIED"] } },
      select: { id: true, title: true, occurredOn: true, kind: true, sourceRefs: true },
    }),
    migratedLegacyIds("record"),
  ])
  const msgIds = rows.flatMap((r) => r.evidence.map((e) => e.sourceId))
  const at = new Map(
    (msgIds.length ? await prisma.chatMessage.findMany({ where: { id: { in: msgIds } }, select: { id: true, createdAt: true } }) : []).map((m) => [m.id, m.createdAt])
  )
  return [
    ...rows.map((r) => {
      const f = fieldsOf(r.payload)
      const times = r.evidence.map((e) => at.get(e.sourceId)?.getTime()).filter((x): x is number => x !== undefined)
      const proxy = times.length ? new Date(Math.min(...times)) : null
      return { title: f.title, date: f.occurredOn, kind: f.kind, proxy: proxy ? new Date(`${proxy.toISOString().slice(0, 10)}T00:00:00Z`) : null }
    }),
    ...legacy.filter((p) => !moved.has(p.id)).map((p) => ({ title: p.title, date: p.occurredOn, kind: p.kind, proxy: proxyOf(p.sourceRefs) })),
  ]
}

/** 앞 45일 · 뒤 7일 안의 비밀 표시. 사건보다 며칠 앞서 나오는 일이 많다 */
export async function secretSignals(msgs: Msg[]): Promise<{ text: string; task: string | null; at: Date }[]> {
  const first = msgs[0]?.at ?? new Date()
  const last = msgs.at(-1)?.at ?? new Date()
  const rows = await prisma.chatMessage.findMany({
    where: {
      // 전사방 글만 — 1:1 · 단톡 · 옴니스 방 글이 기록 제안(모두가 보는 표)으로 새지 않게
      ...PUBLIC_MESSAGE_WHERE,
      createdAt: { gte: new Date(first.getTime() - 45 * DAY_MS), lte: new Date(last.getTime() + 7 * DAY_MS) },
      kind: "NORMAL",
      deletedAt: null,
      OR: ["대외비", "비밀", "비공개", "공개하지", "공개 X", "공개x", "외부에"].map((w) => ({ content: { contains: w } })),
    },
    take: 200,
    select: { content: true, createdAt: true, task: { select: { name: true } } },
  })
  return rows
    .filter((r) => isSecretSignal(r.content))
    .map((r) => ({ text: r.content.slice(0, 300), task: r.task?.name ?? null, at: r.createdAt }))
}

/** 대화 묶음 하나에서 후보를 뽑아 제안으로 남긴다. 반환: 만든 수 · 버린 이유별 수 */
export async function proposeFromMessages(
  msgs: Msg[],
  opts: { trigger: string; triggerTaskId?: string; context?: string; userId?: string }
): Promise<{ created: number; skipped: Record<string, number> }> {
  const skipped: Record<string, number> = {}
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1)
  if (msgs.length === 0) return { created: 0, skipped: { "대화 없음": 1 } }

  const [nearby, signals, pending] = await Promise.all([
    existingNearby(msgs),
    secretSignals(msgs),
    knownProposals(),
  ])
  // 이미 올린 후보도 함께 준다 — 모델이 같은 사건을 다른 말로 다시 내지 않게
  const listed = [
    ...nearby.filter((r) => r.date).map((r) => ({ date: r.date!, title: r.title })),
    ...pending.filter((p) => p.date).map((p) => ({ date: p.date!, title: `${p.title} (후보)` })),
  ]
  const existingText = listed
    .sort((a, b) => b.date.getTime() - a.date.getTime())
    .slice(0, 120)
    .map((r) => `- ${r.date.toISOString().slice(0, 10)} ${r.title}`)
    .join("\n")
  const secretText = signals.map((s) => `- ${kst(s.at).slice(0, 10)}${s.task ? ` (업무: ${s.task})` : ""}: ${s.text.replace(/\s+/g, " ").slice(0, 160)}`).join("\n")

  let raw: string
  try {
    raw = await callGemini(extractionPrompt(msgs, opts.context ?? "", existingText, secretText), "recordPropose", opts.userId, 0.1)
  } catch (err) {
    console.error("[record-proposals] 추출 실패", err)
    return { created: 0, skipped: { "추출 실패": 1 } }
  }
  const m = raw.match(/\{[\s\S]*\}/)
  let candidates: RawCandidate[] = []
  try {
    candidates = m ? ((JSON.parse(m[0]) as { candidates?: RawCandidate[] }).candidates ?? []) : []
  } catch {
    return { created: 0, skipped: { "응답 해석 실패": 1 } }
  }

  let created = 0
  for (const c of candidates) {
    if (c.grade === "EXCLUDE") {
      skip("제외 등급")
      continue
    }
    const kind = RECORD_KINDS.find((k) => k === c.kind)
    const grade = c.grade === "MAJOR" || c.grade === "GENERAL" ? c.grade : null
    const title = typeof c.title === "string" ? c.title.trim().slice(0, 300) : ""
    if (!kind || !grade || !title) {
      skip("형식 오류")
      continue
    }
    // 근거 — 모델이 낸 구절을 서버가 그 대화에서 찾는다. 못 찾은 근거는 버린다(구절 없이 번호만 주면 대화 앞 300자)
    const drafts: EvidenceDraft[] = []
    const evidence: Msg[] = []
    let mismatched = 0
    for (const e of c.evidence ?? []) {
      const n = typeof e === "number" ? e : Number(e?.n)
      const msg = Number.isInteger(n) ? msgs[n - 1] : undefined
      if (!msg || evidence.includes(msg)) continue
      const d = messageEvidence(msg, chatVisibility(msg.room), typeof e === "object" ? e?.quote : null)
      if (!d) {
        mismatched++
        continue
      }
      drafts.push(d)
      evidence.push(msg)
    }
    if (evidence.length === 0) {
      skip(mismatched ? "인용 불일치" : "근거 없음")
      continue
    }
    const occurredOn = typeof c.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.date) ? new Date(`${c.date}T00:00:00Z`) : null
    // 날짜를 모르면 근거 대화 날짜로 대신 잰다 — 날짜 없는 후보가 같은 사건을 다시 올리지 않게
    const me = { title, date: occurredOn, kind, proxy: evidence[0].at }
    // 이미 있는 연혁 · 이미 올린(또는 거절된) 제안과 같은 사건이면 다시 올리지 않는다
    if (nearby.some((r) => isSameEvent(me, r))) {
      skip("이미 있는 연혁")
      continue
    }
    if (pending.some((p) => isSameEvent(me, p))) {
      skip("이미 올린 제안")
      continue
    }

    // 모델이 놓쳐도 근처 비밀 표시가 이 사건을 가리키면 대외비로 올린다 — 틀려도 사람이 풀면 되지만, 놓치면 밖으로 나간다
    const secret = c.confidential === true ? null : confidentialFromSignals(
      { title, organizer: typeof c.organizer === "string" ? c.organizer : null, tasks: evidence.map((e) => e.task ?? "").filter(Boolean) },
      signals
    )

    const fields: ProposalFields = {
      kind,
      grade,
      confidential: c.confidential === true || secret !== null,
      title,
      occurredOn,
      periodRaw: typeof c.period === "string" && c.period.trim() ? c.period.trim().slice(0, 100) : null,
      organizer: typeof c.organizer === "string" && c.organizer.trim() ? c.organizer.trim().slice(0, 200) : null,
    }
    const payload = payloadOf(fields)
    const proposal = await createProposal({
      typeKey: "record",
      op: "create",
      title,
      reason: `${typeof c.reason === "string" ? c.reason.slice(0, 260) : ""}${secret ? ` · 대외비 신호: ${secret.text.replace(/\s+/g, " ").slice(0, 60)}` : ""}`,
      confidence: Math.min(1, Math.max(0, Number(c.confidence) || 0)),
      payload: payload as unknown as Record<string, unknown>,
      trigger: opts.trigger,
      triggerRef: opts.triggerTaskId ? `task:${opts.triggerTaskId}` : null,
      evidence: [...(opts.triggerTaskId ? [wholeSourceEvidence("task", opts.triggerTaskId, ["internal"])] : []), ...drafts],
    })
    pending.push({ title, date: occurredOn, kind, proxy: new Date(`${evidence[0].at.toISOString().slice(0, 10)}T00:00:00Z`) })
    created++

    if (await autoApplicable(payload, proposal.needsWiden)) {
      await acceptRecordProposal(proposal.id, { auto: true })
    }
  }
  return { created, skipped }
}

/** 업무가 끝났을 때 그 대화 전체를 본다 (카드 제안과 같은 자리에서 부른다) */
export async function proposeRecordsFromTask(taskId: string, opts: { userId?: string } = {}) {
  // 옛 표에서 이미 처리한 업무도 다시 보지 않는다
  const [already, legacy] = await Promise.all([
    prisma.proposal.count({ where: { typeKey: "record", triggerRef: `task:${taskId}` } }),
    prisma.recordProposal.count({ where: { triggerTaskId: taskId } }),
  ])
  if (already + legacy > 0) return { created: 0, skipped: { "이미 처리한 업무": 1 } }
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      name: true,
      messages: {
        // 기록 제안은 모두가 본다 — 참여자 전용 방의 글을 넘기지 않는다
        where: { ...PUBLIC_MESSAGE_WHERE, ...NOT_FORWARDED_WHERE, kind: "NORMAL", deletedAt: null },
        orderBy: { createdAt: "asc" },
        take: 300,
        select: { id: true, content: true, createdAt: true, author: { select: { name: true } } },
      },
    },
  })
  if (!task) return { created: 0, skipped: { "업무 없음": 1 } }
  const msgs = task.messages
    .filter((m) => !m.content.startsWith("__"))
    .map((m) => ({ id: m.id, at: m.createdAt, author: m.author.name, content: m.content, task: task.name }))
  return proposeFromMessages(msgs, { trigger: "task_done", triggerTaskId: task.id, userId: opts.userId, context: `업무 「${task.name}」 가 완료됐습니다.` })
}

export function proposeRecordsFromTaskSafe(taskId: string, opts: { userId?: string } = {}): void {
  void proposeRecordsFromTask(taskId, opts).catch((err) => console.error("[record-proposals] 업무 제안 실패", { taskId, err }))
}

/** 하루치 채팅 (업무 안팎 전부). 크론이 부른다 */
export async function proposeRecordsFromChat(since: Date, until = new Date()) {
  const rows = await prisma.chatMessage.findMany({
    // 전사방 글만 — 1:1 · 단톡 · 옴니스 방 글은 참여자만 본다. 하루치를 AI 에 넘겨 기록 제안을 만들기 때문에 여기서 막는다
    where: { ...PUBLIC_MESSAGE_WHERE, ...NOT_FORWARDED_WHERE, createdAt: { gte: since, lt: until }, kind: "NORMAL", deletedAt: null },
    orderBy: { createdAt: "asc" },
    take: 600,
    select: { id: true, content: true, createdAt: true, author: { select: { name: true } }, task: { select: { name: true } } },
  })
  const msgs = rows
    .filter((m) => !m.content.startsWith("__") && m.content.trim().length >= 4)
    .map((m) => ({ id: m.id, at: m.createdAt, author: m.author.name, content: m.content, task: m.task?.name ?? null }))
  // 한 번에 너무 길면 나눈다 — 대화 300개 단위
  let created = 0
  const skipped: Record<string, number> = {}
  for (let i = 0; i < msgs.length; i += 300) {
    const r = await proposeFromMessages(msgs.slice(i, i + 300), { trigger: "chat_daily", context: "하루치 사내 채팅입니다." })
    created += r.created
    for (const [k, v] of Object.entries(r.skipped)) skipped[k] = (skipped[k] ?? 0) + v
  }
  return { messages: msgs.length, created, skipped }
}

// ─── 판단 ───────────────────────────────────────────────────────

export type ProposalEdits = Partial<Omit<ProposalFields, "occurredOn">> & { occurredOn?: string | null }

/** 고친 값을 원안 위에 얹는다. 형식이 틀린 값은 버리고 원안을 둔다 */
export function applyEdits(cur: ProposalFields, e: ProposalEdits): ProposalFields {
  return {
    kind: e.kind && RECORD_KINDS.includes(e.kind) ? e.kind : cur.kind,
    grade: e.grade === "MAJOR" || e.grade === "GENERAL" ? e.grade : cur.grade,
    confidential: typeof e.confidential === "boolean" ? e.confidential : cur.confidential,
    title: typeof e.title === "string" && e.title.trim() ? e.title.trim() : cur.title,
    occurredOn: e.occurredOn === undefined ? cur.occurredOn : dateOf(e.occurredOn),
    periodRaw: e.periodRaw === undefined ? cur.periodRaw : e.periodRaw || null,
    organizer: e.organizer === undefined ? cur.organizer : e.organizer || null,
  }
}

const sameFields = (a: ProposalFields, b: ProposalFields) =>
  a.kind === b.kind &&
  a.grade === b.grade &&
  a.confidential === b.confidential &&
  a.title === b.title &&
  (a.occurredOn?.getTime() ?? null) === (b.occurredOn?.getTime() ?? null) &&
  a.periodRaw === b.periodRaw &&
  a.organizer === b.organizer

/**
 * 채택한다. edits 가 원안과 다르면 「수정 채택」으로 남긴다 — 정확도에서는 원안과 다름으로 센다.
 * auto 면 사람 확인 없이 등록한 것으로 남긴다.
 */
export async function acceptRecordProposal(
  id: string,
  opts: { userId?: string; auto?: boolean; edits?: ProposalEdits } = {}
): Promise<{ recordId: string } | { error: string }> {
  const p = await findProposal("record", id)
  if (!p) return { error: "제안을 찾지 못했습니다" }
  if (p.status !== "pending") return { error: `이미 처리된 제안입니다 (${p.status})` }

  const cur = fieldsOf(p.payload)
  const next = applyEdits(cur, opts.edits ?? {})
  const edited = !sameFields(cur, next)

  // 채택된 연혁의 고치기 제안(C3) — 새 줄을 만들지 않고 그 줄을 고친다. 자동 반영하지 않는다(늘 사람이 본다)
  if (p.op === "update") {
    if (opts.auto) return { error: "고치기 제안은 자동 반영하지 않습니다" }
    if (!p.objectId) return { error: "고칠 연혁이 없습니다" }
    const objectId = p.objectId
    const r = await editRecord(objectId, { title: next.title, occurredOn: next.occurredOn, organizer: next.organizer, kind: next.kind }, "human", (tx) =>
      markDecided(tx, p, { status: "accepted", userId: opts.userId, payload: payloadOf(next) as unknown as Record<string, unknown>, edited, objectId })
    )
    if ("error" in r) return r
    await writeActivity({
      userId: opts.userId,
      action: "company.record.updated",
      entity: "COMPANY_RECORD",
      entityId: objectId,
      title: `연혁 고치기 제안 채택: ${next.title}${r.changed.length ? ` (${r.changed.join(" · ")})` : ""}`,
      metadata: { via: "record-proposal", proposalId: id, changed: r.changed },
    })
    return { recordId: objectId }
  }

  const parsed = CompanyRecordSchema.safeParse(recordInputFrom(next, { auto: !!opts.auto }))
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "잘못된 값" }
  const data = recordData(parsed.data)
  const dedupeKey = recordDedupeKey({
    kind: data.kind,
    title: data.title,
    organizer: data.organizer,
    partner: data.partner,
    startsOn: parsed.data.startsOn,
    periodRaw: data.periodRaw,
  })

  try {
    const record = await prisma.$transaction(async (tx) => {
      await setActor(tx, opts.auto ? "ai" : "human")
      const r = await tx.companyRecord.create({ data: { dedupeKey, source: "옴니스 제안", ...data } })
      await markDecided(tx, p, {
        status: opts.auto ? "auto_applied" : "accepted",
        userId: opts.userId,
        payload: payloadOf(next) as unknown as Record<string, unknown>,
        edited,
        objectId: r.id,
      })
      return r
    })
    await writeActivity({
      userId: opts.userId,
      action: "company.record.created",
      entity: "COMPANY_RECORD",
      entityId: record.id,
      title: `${opts.auto ? "연혁 자동 등록" : edited ? "연혁 제안 수정 채택" : "연혁 제안 채택"}: [${RECORD_KIND_LABEL[record.kind]}] ${record.title}`,
      metadata: { via: "record-proposal", proposalId: id },
    })
    return { recordId: record.id }
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return { error: "같은 연혁이 이미 있습니다 — 제외로 처리하세요" }
    throw err
  }
}

export async function rejectRecordProposal(id: string, userId?: string): Promise<{ ok: true } | { error: string }> {
  const p = await findProposal("record", id)
  if (!p) return { error: "제안을 찾지 못했습니다" }
  if (p.status !== "pending") return { error: `이미 처리된 제안입니다 (${p.status})` }
  await markDecided(prisma, p, { status: "rejected", userId })
  return { ok: true }
}

/** 채택 · 자동 등록을 되돌린다 — 만든 연혁을 지우고 정확도에 「원안과 다름」으로 남긴다 */
export async function revertRecordProposal(id: string, userId?: string): Promise<{ ok: true } | { error: string }> {
  const p = await findProposal("record", id)
  if (!p) return { error: "제안을 찾지 못했습니다" }
  if ((p.status !== "accepted" && p.status !== "auto_applied") || p.revertedAt) return { error: "되돌릴 수 있는 제안이 아닙니다" }
  // 고치기 제안(C3)은 연혁을 새로 만들지 않았다 — 지우면 원래 있던 연혁이 사라진다. 고친 값은 연혁 화면에서 다시 고친다
  if (p.op === "update") return { error: "고치기 제안은 여기서 되돌리지 않습니다 — 연혁 화면에서 값을 고쳐 주세요" }
  await prisma.$transaction(async (tx) => {
    await setActor(tx, "human")
    if (p.objectId) await tx.companyRecord.deleteMany({ where: { id: p.objectId } })
    await tx.proposal.update({
      where: { id },
      // 사람이 채택한 것을 되돌리면 그 판단을 거절로 바꾼다. 자동 등록은 revertedAt 이 「원안과 다름」을 뜻한다
      data: p.status === "accepted" ? { status: "rejected", revertedAt: new Date(), objectId: null } : { revertedAt: new Date(), objectId: null },
    })
    await tx.evidence.updateMany({ where: { proposalId: id }, data: { objectId: null } })
  })
  await writeActivity({
    userId,
    action: "company.record.deleted",
    entity: "COMPANY_RECORD",
    entityId: p.objectId ?? id,
    title: `연혁 제안 되돌림: ${p.title}`,
    metadata: { via: "record-proposal", proposalId: id },
  })
  return { ok: true }
}
