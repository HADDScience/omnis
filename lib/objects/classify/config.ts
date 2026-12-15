// 옴니스 코어 분류(P8) 설정 — 전부 env 로 바꾼다. 순수(prisma 없음).
// 설계: mydocs/plans/2026-11-27-ontology-phase1.md §5-2 · P8 행

export type ClassifyMode = "off" | "dry" | "on"

/**
 * 분류가 읽는 곳 — company: 전사방(업무 글 포함) · omnis: 옴니스 1:1 방의 본인 글(C1, 사용자 결정 2026-12-04) ·
 * mail: 대상자(collect.mail.users)가 새로 받은 · 보낸 메일 — 글마다 처리(dry)만 읽는다. 새벽 분류는 채팅만(2026-12-15 정우창)
 */
export type ClassifySource = "company" | "omnis" | "mail"
export const CLASSIFY_SOURCES: readonly ClassifySource[] = ["company", "omnis", "mail"]

export interface ClassifyConfig {
  /** off: 돌지 않는다(기본) · dry: 제안을 만들지 않고 결과만 기록 · on: 제안을 만든다(옛 하루치 연혁 추출 대신) */
  mode: ClassifyMode
  /** 단계 B 유형 고르기 — 설계서 Q8 (a): lite */
  pickModel: string
  /** 단계 C 칸 채우기 — 설계서 Q8 (a): flash */
  fillModel: string
  /** 관계 가리기(C3, 글마다 처리만) — flash-lite, 한 번에 묻기(실험 2026-12-04) */
  relateModel: string
  /** 생각 수준 — 둘 다 짧은 구조화 출력이라 MINIMAL(3.6-flash 는 thinkingBudget 0 을 거절한다) */
  thinking: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | null
  /** 하루 제안 상한(만든 제안 수, 한국 날짜). 사람이 판단을 따라갈 수 있는 만큼 */
  dailyProposals: number
  /** 몇 일 전 글까지 보나 — 카톡 이식은 옛 날짜로 들어온다. 이미 본 글은 지난 실행 기록으로 건너뛴다 */
  lookbackDays: number
  /** 묶음 하나의 글 수(방 · 한국 날짜별) */
  batchSize: number
  /** 출력 토큰 상한 — 잘린 응답은 다시 보내지 않고 버린다(한국어 반복 루프) */
  pickMaxTokens: number
  fillMaxTokens: number
  relateMaxTokens: number
  /** 이보다 짧은 글은 단계 A 에서 뺀다 */
  minChars: number
  /** 읽는 곳 — OMNIS_CLASSIFY_SOURCES. 기본 company 하나(지금과 같다) */
  sources: ClassifySource[]
}

const int = (v: string | undefined, d: number, min = 0) => {
  const n = Number(v)
  return Number.isFinite(n) && n >= min ? Math.floor(n) : d
}

export function classifyMode(v: string | undefined): ClassifyMode {
  const s = (v ?? "").trim().toLowerCase()
  return s === "dry" || s === "on" ? s : "off"
}

/** "company,omnis,mail" → ["company", "omnis", "mail"]. 모르는 이름은 버리고, company 는 늘 넣는다 */
export function classifySources(v: string | undefined): ClassifySource[] {
  const want = new Set((v ?? "").split(",").map((s) => s.trim().toLowerCase()))
  return CLASSIFY_SOURCES.filter((s) => s === "company" || want.has(s))
}

/** env 는 flagEnv() — 스위치 자리(OMNIS_CLASSIFY · OMNIS_CLASSIFY_SOURCES)가 Global Config 값으로 바뀐 것 */
export function classifyConfig(env: Record<string, string | undefined>): ClassifyConfig {
  const thinking = (env.OMNIS_CLASSIFY_THINKING ?? "MINIMAL").trim().toUpperCase()
  return {
    mode: classifyMode(env.OMNIS_CLASSIFY),
    pickModel: env.OMNIS_CLASSIFY_PICK_MODEL || env.GEMINI_LITE_MODEL || "gemini-3.5-flash-lite",
    fillModel: env.OMNIS_CLASSIFY_FILL_MODEL || env.GEMINI_MODEL || "gemini-3.6-flash",
    relateModel: env.OMNIS_COLLECT_RELATE_MODEL || env.GEMINI_LITE_MODEL || "gemini-3.5-flash-lite",
    thinking: thinking === "OFF" || thinking === "" ? null : (["MINIMAL", "LOW", "MEDIUM", "HIGH"].includes(thinking) ? (thinking as ClassifyConfig["thinking"]) : "MINIMAL"),
    dailyProposals: int(env.OMNIS_CLASSIFY_DAILY_PROPOSALS, 10),
    lookbackDays: int(env.OMNIS_CLASSIFY_LOOKBACK_DAYS, 14, 1),
    batchSize: Math.min(int(env.OMNIS_CLASSIFY_BATCH, 40, 5), 80),
    pickMaxTokens: 1024,
    fillMaxTokens: 768,
    relateMaxTokens: 128,
    minChars: 20,
    sources: classifySources(env.OMNIS_CLASSIFY_SOURCES),
  }
}
