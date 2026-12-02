// 옴니스 코어 근거(Evidence) — 제안의 값이 어느 원문의 어디에서 나왔나. P7 에서 연혁 · 카드 제안이 처음 쓴다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §2-3 「Evidence」
//
// 위치는 서버가 찾는다. 모델이 낸 인용(quote)을 원문에서 찾고(공백 · 줄바꿈 정규화), 못 찾으면 그 근거를 버린다.
// 문자 위치(spanStart · spanEnd)는 서버가 찾은 원문 좌표만 남긴다 — 모델이 센 글자 위치는 믿지 않는다.
// 인용은 300자까지 복사한다(결정 기록 Q7). 원천 전체를 가리키는 근거(업무 하나)는 인용 없이 남긴다.
//
// 데이터 · 순수 함수만 둔다(prisma 를 들이지 않는다). 시험: lib/objects/evidence.test.ts
import { createHash } from "node:crypto"
import { QUOTE_MAX, mergeVisibility, type EvidenceSourceKind } from "./records"

export interface EvidenceDraft {
  sourceKind: EvidenceSourceKind
  sourceId: string
  /** null 이면 대상 전체의 근거 */
  fieldKey: string | null
  spanStart: number | null
  spanEnd: number | null
  quote: string | null
  quoteHash: string
  visibility: string[]
  /** 원천이 이미 지워졌거나 가려졌다(옛 제안을 옮길 때) */
  goneAt?: Date | null
}

/** 대조용 정규화 — NFC, 공백 · 줄바꿈 묶음은 빈칸 하나, 앞뒤 공백 없음 */
export function normalizeQuote(s: string): string {
  return s.normalize("NFC").replace(/\s+/g, " ").trim()
}

/** 모델이 인용 앞뒤에 붙이는 따옴표 · 말줄임 */
const WRAP = /^[\s"'“”‘’「」『』…]+|[\s"'“”‘’「」『』…]+$/g

export const quoteHashOf = (quote: string | null) => createHash("sha256").update(quote === null ? "" : normalizeQuote(quote)).digest("hex")

/**
 * 원문에서 인용을 찾는다 — 공백 차이는 무시하고, 원문 좌표 [start, end) 로 돌려준다. 못 찾으면 null.
 * 인용이 300자를 넘으면 앞 300자(정규화 기준)로 찾는다.
 */
export function findQuote(source: string, quote: string): { start: number; end: number } | null {
  const q = normalizeQuote(quote.replace(WRAP, "")).slice(0, QUOTE_MAX).trim()
  if (q.length < 2) return null
  // 원문을 정규화하면서 정규화 글자마다 원문 위치를 적는다
  const src = source.normalize("NFC")
  const chars: string[] = []
  const at: number[] = []
  let inSpace = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (/\s/.test(c)) {
      if (!inSpace && chars.length) {
        chars.push(" ")
        at.push(i)
      }
      inSpace = true
      continue
    }
    inSpace = false
    chars.push(c)
    at.push(i)
  }
  const norm = chars.join("")
  const k = norm.indexOf(q)
  if (k < 0) return null
  return { start: at[k], end: at[k + q.length - 1] + 1 }
}

/**
 * 메시지 하나의 근거. quote 가 있으면 원문에서 찾아 그 자리만, 못 찾으면 null(버린다).
 * quote 가 없으면 메시지 앞 300자를 근거로 삼는다(번호로만 근거를 고른 옛 흐름).
 */
export function messageEvidence(
  msg: { id: string; content: string },
  visibility: readonly string[],
  quote?: string | null,
  fieldKey: string | null = null
): EvidenceDraft | null {
  const src = msg.content.normalize("NFC")
  let start: number
  let end: number
  if (quote && quote.trim()) {
    const hit = findQuote(src, quote)
    if (!hit) return null
    ;({ start, end } = hit)
  } else {
    const lead = src.length - src.trimStart().length
    start = lead
    end = Math.min(src.length, lead + QUOTE_MAX)
  }
  const text = src.slice(start, end).trim()
  if (!text) return null
  return {
    sourceKind: "chat_message",
    sourceId: msg.id,
    fieldKey,
    spanStart: start,
    spanEnd: end,
    quote: text.slice(0, QUOTE_MAX),
    quoteHash: quoteHashOf(text),
    visibility: mergeVisibility(visibility),
  }
}

/** 원천 전체를 가리키는 근거(업무 하나 · 파일 하나) — 인용 없이 */
export function wholeSourceEvidence(sourceKind: EvidenceSourceKind, sourceId: string, visibility: readonly string[]): EvidenceDraft {
  return { sourceKind, sourceId, fieldKey: null, spanStart: null, spanEnd: null, quote: null, quoteHash: quoteHashOf(null), visibility: mergeVisibility(visibility) }
}

/**
 * 채팅 글의 공개 범위 토큰 — 전사방(또는 방 없는 업무 글)은 재직 구성원 누구나(internal), 그 밖의 방은 그 방 참여자만.
 * 규칙은 lib/objects/viewer.ts(#160) 와 같다.
 */
export function chatVisibility(room: { id: string; kind: string } | null | undefined): string[] {
  if (!room || room.kind === "COMPANY") return ["internal"]
  return mergeVisibility(["internal", `room:${room.id}`])
}

/** 근거들의 공개 범위를 합친다 */
export const evidenceVisibility = (drafts: readonly EvidenceDraft[]) => mergeVisibility(...drafts.map((d) => d.visibility))

/**
 * 유형 범위보다 근거 범위가 좁나 — 방 · 그룹 토큰이 유형에 없으면 늘 사람이 본다(§2-4: AI 는 좁히기만 한다).
 * internal 은 재직 구성원 누구나라 좁힘으로 보지 않는다(제안 목록 자체가 재직 구성원에게만 열린다).
 */
export function needsWidenOf(visibility: readonly string[], typeTokens: readonly string[]): boolean {
  const allowed = new Set(["internal", ...typeTokens])
  return visibility.some((t) => !allowed.has(t))
}
