// 지원자 AI 요약 — 한 줄 요약 · 키워드 · 추천 프로젝트(공고의 tracks 중) · 추천 이유 · 면접 때 물어볼 것.
// 지원 동기와 첨부 이력서 · 포트폴리오(PDF 글자)만 읽는다. 연락처 · 이메일 · 주민번호 모양은 모델에 보내기 전에 가리고,
// 모델이 낸 글에 그런 모양이 섞이면 버린다. 저장 · 모델 호출은 lib/hr/summary-server.ts.
// 기준 결과: 2026-12-01 인턴 면접 때 손으로 만든 표(면접자료_대표님_261201_WC_02.md).
// prisma 를 들이지 않는다(단위 시험이 DB 없이 돈다).
import { z } from "zod"
import type { JobTrack } from "./job-tracks"

/** 문서 하나에서 모델에 보내는 글자 수 상한 — 이력서 · 포트폴리오 각각 */
export const DOC_CHAR_LIMIT = 12_000

export interface SummaryDoc {
  /** 지원 동기 · 이력서 · 포트폴리오 */
  label: string
  /** 읽은 글. 못 읽었으면 null */
  text: string | null
  /** 못 읽은 까닭 */
  note?: string
}

export interface SummarySource {
  label: string
  status: "read" | "empty" | "missing"
  chars: number
  truncated: boolean
  note?: string
}

export interface ApplicantSummary {
  summary: string
  keywords: string[]
  /** 공고 tracks 의 value. 고를 근거가 없으면 null */
  track: string | null
  trackReason: string
  questions: string[]
}

// ─── 개인정보 가리기 ───

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
// 010-1234-5678 · 01012345678 · +82 10 1234 5678 · 031-123-4567
const PHONE = /(?:\+?82[\s-]?)?0?1[016789][\s.-]?\d{3,4}[\s.-]?\d{4}|\b0\d{1,2}[\s.-]\d{3,4}[\s.-]\d{4}\b/g
// 주민등록번호 · 외국인등록번호 모양
const RRN = /\b\d{6}[\s-]?[1-8]\d{6}\b/g

/** 모델에 보내기 전에 연락처 · 이메일 · 주민번호 모양을 가린다 */
export function redact(text: string): string {
  return text.replace(EMAIL, "[이메일]").replace(RRN, "[주민번호]").replace(PHONE, "[연락처]")
}

/** 모델이 낸 글에 개인정보 모양이 있나 — 있으면 그 글은 저장하지 않는다 */
export function hasPersonalInfo(text: string): boolean {
  const t = text.replace(/\[(이메일|연락처|주민번호)\]/g, "")
  return new RegExp(EMAIL.source).test(t) || new RegExp(RRN.source).test(t) || new RegExp(PHONE.source).test(t)
}

/** 문서 → 모델에 보낼 조각과 출처 기록. 길면 앞에서 자른다 */
export function prepareDocs(docs: SummaryDoc[], limit = DOC_CHAR_LIMIT): { blocks: string[]; sources: SummarySource[] } {
  const blocks: string[] = []
  const sources: SummarySource[] = []
  for (const d of docs) {
    if (d.text === null) {
      sources.push({ label: d.label, status: "missing", chars: 0, truncated: false, note: d.note })
      continue
    }
    const clean = redact(d.text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim())
    if (!clean) {
      sources.push({ label: d.label, status: "empty", chars: 0, truncated: false, note: d.note ?? "글자를 읽지 못함(스캔본일 수 있음)" })
      continue
    }
    const truncated = clean.length > limit
    const body = truncated ? clean.slice(0, limit) : clean
    sources.push({ label: d.label, status: "read", chars: body.length, truncated })
    blocks.push(`<<${d.label}${truncated ? " (앞부분만)" : ""}>>\n${body}\n<</${d.label}>>`)
  }
  return { blocks, sources }
}

// ─── 프롬프트 ───

export function summaryPrompt(input: { jobTitle: string; tracks: JobTrack[]; interests: string[]; blocks: string[] }): string {
  const tracks = input.tracks.map((t) => `- ${t.value}: ${t.label}`).join("\n")
  const picked = input.interests.length ? input.interests.join(", ") : "(고르지 않음)"
  return [
    `채용 공고 「${input.jobTitle}」 지원자의 서류를 읽고 면접관이 볼 요약을 만든다.`,
    "",
    "지켜야 할 것",
    "1. 아래 서류에 적힌 것만 쓴다. 서류에 없는 경력 · 성과 · 숫자 · 기술 이름을 만들거나 짐작해 넣지 않는다. 근거가 없는 칸은 빈 글자나 빈 목록으로 둔다.",
    "2. 이름 · 연락처 · 이메일 · 주소 · 생년월일 · 학번 · 주민번호를 쓰지 않는다. 서류에 [연락처] 같은 가림 표시가 있으면 무시한다.",
    "3. 한국어로, 번역투 없이 쓴다. 사물을 주어로 세우지 않고, 「~를 통해」 「~에 의해」 「~를 가지고 있다」를 쓰지 않는다. 한 줄 요약과 추천 이유는 「~함」 「~하고 있음」 「~라고 썼음」처럼 짧게 끝맺는다.",
    "4. 칭찬 · 평가 형용사(뛰어난 · 탁월한 · 우수한 등)를 붙이지 않는다. 한 일과 쓴 말만 옮긴다.",
    "",
    "공고에 적힌 프로젝트(추천 프로젝트는 이 value 중 하나만, 고를 근거가 없으면 null)",
    tracks,
    `지원자가 고른 관심 분야 value: ${picked}`,
    "",
    "만들 것 — JSON 하나만 낸다. 다른 글 · 코드 블록 표시 없이.",
    "{",
    '  "summary": "한 줄 요약 — 무엇을 해 봤고 지금 무엇을 하고 있는지, 120자 안쪽",',
    '  "keywords": ["서류에 나온 기술 · 경험 · 자격 낱말 3~6개, 각 20자 안쪽"],',
    '  "track": "위 value 중 하나 또는 null",',
    '  "trackReason": "그 프로젝트를 고른 까닭 — 서류에 쓴 관심 · 경험을 근거로, 150자 안쪽",',
    '  "questions": ["면접 때 물어볼 것 1~3개 — 서류에 쓴 경험을 더 깊이 묻는 질문, 면접관이 지원자에게 하는 말투(~나요?), 각 120자 안쪽"]',
    "}",
    "",
    "서류",
    ...input.blocks,
  ].join("\n")
}

// ─── 모델 출력 읽기 ───

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const Raw = z.object({
  summary: z.string(),
  keywords: z.array(z.string()).default([]),
  track: z.string().nullable().default(null),
  trackReason: z.string().default(""),
  questions: z.array(z.string()).default([]),
})

/**
 * 모델 글 → 요약. JSON 이 아니거나 한 줄 요약이 비었거나 개인정보 모양이 섞였으면 null(저장하지 않는다).
 * 공고에 없는 프로젝트를 고르면 추천을 비운다.
 */
export function parseSummary(text: string, tracks: JobTrack[]): ApplicantSummary | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  let json: unknown
  try {
    json = JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
  const r = Raw.safeParse(json)
  if (!r.success) return null
  const v = r.data
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim()
  const out: ApplicantSummary = {
    summary: clip(tidy(v.summary), 200),
    keywords: [...new Set(v.keywords.map(tidy).filter(Boolean))].slice(0, 6).map((k) => clip(k, 30)),
    track: v.track && tracks.some((t) => t.value === v.track) ? v.track : null,
    trackReason: clip(tidy(v.trackReason), 240),
    questions: v.questions.map(tidy).filter(Boolean).slice(0, 3).map((q) => clip(q, 200)),
  }
  if (!out.track) out.trackReason = ""
  if (!out.summary) return null
  if (hasPersonalInfo([out.summary, ...out.keywords, out.trackReason, ...out.questions].join("\n"))) return null
  return out
}

/** 저장된 sources(Json) 를 읽는다 — 모양이 다르면 빈 목록 */
export function readSources(v: unknown): SummarySource[] {
  if (!Array.isArray(v)) return []
  return v.filter((x): x is SummarySource => !!x && typeof x === "object" && typeof (x as SummarySource).label === "string")
}

/** 추천 프로젝트 라벨 — 공고 목록에 없으면 value 그대로 */
export const trackLabel = (value: string | null, tracks: JobTrack[]) => (value ? (tracks.find((t) => t.value === value)?.label ?? value) : null)
