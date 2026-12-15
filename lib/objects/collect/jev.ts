// Jev(TypeSafe System One) — 고르기 전용 모델. 옴니스 코어 관계 가리기(C3)에 쓴다. prisma 없음(비용 기록은 부르는 쪽).
//
// 길은 Vercel AI Gateway 하나(설계 2판 §A-4 ①, 2026-12-14 정우창): 모델은 typesafe-ai/jev-1.14.0 고정(별칭 jev 는 버전이 바뀐다),
// 요청마다 zeroDataRetention: true. TypeSafe 를 직접 부르지 않는다. 키는 AI_GATEWAY_API_KEY(HADD Science 팀 키 omnis-jev).
// 근거: omnis-routing-eval-261203 「Jev 추가」 — test 88.0% 대 Gemini 82.6%, ECE 0.025.
import { KRW_PER_USD } from "@/lib/ai-pricing"
import type { JevQuestion } from "./relate"

export const JEV_MODEL = "typesafe-ai/jev-1.14.0"
export const JEV_URL = "https://ai-gateway.vercel.sh/typesafe/v1/systemone"
/** 글마다 처리는 40초 안에 끝나야 한다 — Jev 는 보통 0.5초, 넘으면 그 건만 Gemini 로 */
export const JEV_TIMEOUT_MS = 8_000
/** Gateway 가 비용을 안 돌려줄 때 — 입력 100만 토큰당 0.042달러(Gateway 모델 표, 출력 0) */
const USD_PER_INPUT_TOKEN = 0.042 / 1_000_000

export interface JevOut {
  choice: string
  probabilities: Record<string, number>
  confidence: number | null
  inputTokens: number
  outputTokens: number
  costUsd: number
  costKrw: number
  model: string
  ms: number
}

/** 실패 — 까닭은 실행 기록에 그대로 남는다(키 값은 들어가지 않는다) */
export class JevError extends Error {}

export type JevCall = (q: JevQuestion) => Promise<JevOut>

/** 여러 문항을 한 번에(글 분류 새 흐름 — 업무 · 지식 두 문항) — state 는 객체도 된다 */
export interface JevAskMany {
  state: unknown
  questions: Record<string, { instructions: string; criteria: Record<string, string> }>
}
export interface JevManyOut {
  answers: Record<string, { choice: string; probabilities: Record<string, number> }>
  inputTokens: number
  outputTokens: number
  costUsd: number
  costKrw: number
  model: string
  ms: number
}
export type JevManyCall = (q: JevAskMany) => Promise<JevManyOut>

/** 요청 본문 — 시험이 모양을 본다 */
export function jevBody(q: JevQuestion) {
  return {
    model: JEV_MODEL,
    state: q.state,
    questions: { relation: { type: "choice", instructions: q.instructions, criteria: q.criteria } },
    providerOptions: { gateway: { zeroDataRetention: true } },
  }
}

/** 요청 본문(여러 문항) — 시험이 모양을 본다 */
export function jevManyBody(q: JevAskMany) {
  return {
    model: JEV_MODEL,
    state: q.state,
    questions: Object.fromEntries(Object.entries(q.questions).map(([k, v]) => [k, { type: "choice", instructions: v.instructions, criteria: v.criteria }])),
    providerOptions: { gateway: { zeroDataRetention: true } },
  }
}

type JevRaw = {
  model?: string
  answers?: Record<string, { type?: string; choice?: string; confidence?: number; probabilities?: Record<string, number> } | undefined>
  usage?: { input_tokens?: number; output_tokens?: number }
  provider_metadata?: { gateway?: { cost?: string } }
}

/** Gateway 에 한 번 — 키 · 시간 초과 · HTTP 실패는 JevError */
async function postJev(body: unknown, opts: { key?: string; timeoutMs?: number; fetchImpl?: typeof fetch }): Promise<{ j: JevRaw | null; ms: number }> {
  const key = opts.key ?? process.env.AI_GATEWAY_API_KEY
  if (!key) throw new JevError("키 없음")
  const t0 = Date.now()
  let res: Response
  try {
    res = await (opts.fetchImpl ?? fetch)(JEV_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? JEV_TIMEOUT_MS),
    })
  } catch (err) {
    throw new JevError((err as Error)?.name === "TimeoutError" ? "시간 초과" : `연결 실패: ${String((err as Error)?.message ?? err).slice(0, 80)}`)
  }
  const ms = Date.now() - t0
  if (!res.ok) throw new JevError(`HTTP ${res.status}`)
  return { j: (await res.json().catch(() => null)) as JevRaw | null, ms }
}

const costOf = (j: JevRaw | null) => {
  const inputTokens = j?.usage?.input_tokens ?? 0
  const reported = Number(j?.provider_metadata?.gateway?.cost)
  const costUsd = Number.isFinite(reported) && reported > 0 ? reported : inputTokens * USD_PER_INPUT_TOKEN
  return { inputTokens, outputTokens: j?.usage?.output_tokens ?? 0, costUsd, costKrw: costUsd * KRW_PER_USD }
}

/** 여러 문항 Jev — 문항 하나라도 답 모양이 틀리면 실패(그 글은 기록에 오류로 남는다) */
export function gatewayJevMany(opts: { key?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): JevManyCall {
  return async (q) => {
    const { j, ms } = await postJev(jevManyBody(q), opts)
    const answers: JevManyOut["answers"] = {}
    for (const [k, v] of Object.entries(q.questions)) {
      const a = j?.answers?.[k]
      if (!a || a.type !== "choice" || typeof a.choice !== "string" || !(a.choice in v.criteria)) throw new JevError(`답 모양이 틀림(${k})`)
      answers[k] = { choice: a.choice, probabilities: a.probabilities ?? {} }
    }
    return { answers, ...costOf(j), model: j?.model ?? JEV_MODEL, ms }
  }
}

/** Gateway 로 부르는 Jev. 키가 없으면 부르지 않고 실패한다(그 건은 Gemini 로) */
export function gatewayJev(opts: { key?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): JevCall {
  const key = opts.key ?? process.env.AI_GATEWAY_API_KEY
  const doFetch = opts.fetchImpl ?? fetch
  return async (q) => {
    if (!key) throw new JevError("키 없음")
    const t0 = Date.now()
    let res: Response
    try {
      res = await doFetch(JEV_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(jevBody(q)),
        signal: AbortSignal.timeout(opts.timeoutMs ?? JEV_TIMEOUT_MS),
      })
    } catch (err) {
      throw new JevError((err as Error)?.name === "TimeoutError" ? "시간 초과" : `연결 실패: ${String((err as Error)?.message ?? err).slice(0, 80)}`)
    }
    const ms = Date.now() - t0
    if (!res.ok) throw new JevError(`HTTP ${res.status}`)
    const j = (await res.json().catch(() => null)) as {
      model?: string
      answers?: { relation?: { type?: string; choice?: string; confidence?: number; probabilities?: Record<string, number> } }
      usage?: { input_tokens?: number; output_tokens?: number }
      provider_metadata?: { gateway?: { cost?: string } }
    } | null
    const a = j?.answers?.relation
    if (!a || a.type !== "choice" || typeof a.choice !== "string" || !(a.choice in q.criteria)) throw new JevError("답 모양이 틀림")
    const inputTokens = j?.usage?.input_tokens ?? 0
    const reported = Number(j?.provider_metadata?.gateway?.cost)
    const costUsd = Number.isFinite(reported) && reported > 0 ? reported : inputTokens * USD_PER_INPUT_TOKEN
    return {
      choice: a.choice,
      probabilities: a.probabilities ?? {},
      confidence: typeof a.confidence === "number" ? a.confidence : null,
      inputTokens,
      outputTokens: j?.usage?.output_tokens ?? 0,
      costUsd,
      costKrw: costUsd * KRW_PER_USD,
      model: j?.model ?? JEV_MODEL,
      ms,
    }
  }
}
