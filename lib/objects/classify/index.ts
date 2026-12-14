// 옴니스 코어 분류(P8) — 채팅 · 카톡 이식 글(전사방 · 업무 글)에서 새 정보를 유형으로 분류해 제안으로 올린다.
// 첫 대상은 record(연혁 · 실적). OMNIS_CLASSIFY = off(기본) | dry | on.
// 읽는 곳: OMNIS_CLASSIFY_SOURCES = company(기본, 전사방) | company,omnis(옴니스 1:1 방의 본인 글까지, C1).
//
// 흐름(§5-2): A 거르기(규칙) → B 유형 고르기(lite) → C 칸 채우기(flash, 칸마다 인용) → 서버가 인용을 원문에서 찾는다 →
// D 같은 것 찾기(isSameEvent) → E 공개 범위(근거 합) → F 저장(on) → G 자동 승인(유형 기준).
// 비용: AiUsage feature "classify"(사람 없음, 글마다 처리는 "classify.collect") — 회사 월 예산에 들어가고, 실행이 큰 실행 기준을 넘으면 큰 실행 기록(#315)에 남는다.
// 실행당 상한은 두지 않는다(2026-12-02 결정 「편리성 먼저」). 회사 월 예산을 넘었으면 돌지 않는다.
import { callGemini } from "@/lib/ai"
import { prisma } from "@/lib/db"
import { GeminiQuotaError } from "@/lib/gemini-usage"
import { loadBudget, recordBigRun } from "@/lib/ai-budget"
import { classifyConfig, type ClassifyConfig } from "./config"
import { flagEnv } from "@/lib/flags"
import { classify, StopRun, type Caller, type RunResult } from "./pipeline"
import { loadClassifyInput } from "./source"
import { applyActions, newRunId, writeRunLog } from "./store"

export { classifyConfig, classifyMode } from "./config"
export { recordClassifyDay } from "./store"

/**
 * callGemini 로 부르는 caller — AiUsage feature 는 새벽 분류 "classify", 글마다 처리 "classify.collect"(COLLECT_FEATURE).
 * 사람 몫이 아니다 — userId 를 넘기지 않아 사람의 하루 상한 · 내 사용량에 잡히지 않는다
 */
export function geminiCaller(cfg: ClassifyConfig, feature = "classify"): Caller {
  return async (stage, prompt) => {
    let info = { finishReason: "", inputTokens: 0, outputTokens: 0, costKrw: 0 }
    try {
      const text = await callGemini(prompt, feature, undefined, 0.1, {
        model: stage === "pick" ? cfg.pickModel : stage === "relate" ? cfg.relateModel : cfg.fillModel,
        json: true,
        maxOutputTokens: stage === "pick" ? cfg.pickMaxTokens : stage === "relate" ? cfg.relateMaxTokens : cfg.fillMaxTokens,
        ...(cfg.thinking ? { thinkingLevel: cfg.thinking } : {}),
        onResult: (r) => (info = r),
      })
      return { text, ...info }
    } catch (err) {
      if (err instanceof GeminiQuotaError) throw new StopRun("Gemini 하루 한도")
      throw err
    }
  }
}

export interface ClassifyRunOut {
  runId: string | null
  skipped: string | null
  result: Omit<RunResult, "actions" | "seen" | "samples"> | null
  applied: Awaited<ReturnType<typeof applyActions>> | null
}

/** 크론 · 이식 뒤에 부른다. off 면 아무것도 하지 않는다 */
export async function runClassify(
  opts: { trigger: string; now?: Date; env?: Record<string, string | undefined>; deadline?: number } = { trigger: "chat_daily" }
): Promise<ClassifyRunOut> {
  const cfg = classifyConfig(opts.env ?? (await flagEnv()))
  if (cfg.mode === "off") return { runId: null, skipped: "off", result: null, applied: null }
  const now = opts.now ?? new Date()
  const input = await loadClassifyInput(prisma, { since: new Date(now.getTime() - cfg.lookbackDays * 86_400_000), until: now, now, lookbackDays: cfg.lookbackDays, sources: cfg.sources })
  const budget = await loadBudget()
  if (input.monthKrw >= budget.monthlyKrw) return { runId: null, skipped: "회사 월 예산 초과", result: null, applied: null }

  const runId = newRunId()
  const t0 = Date.now()
  const res = await classify(input, cfg, geminiCaller(cfg), { mode: cfg.mode, now, deadline: opts.deadline })
  const applied = cfg.mode === "on" ? await applyActions(res, runId) : null
  await writeRunLog(runId, res, applied, opts.trigger, input.outside)
  await recordBigRun({
    kind: "classify",
    refId: runId,
    userId: null,
    question: `분류 ${cfg.mode} · ${opts.trigger} · 글 ${res.messages}건`,
    model: `${cfg.pickModel} + ${cfg.fillModel}`,
    turns: res.calls.pick + res.calls.fill,
    tools: { pick: res.calls.pick, fill: res.calls.fill },
    inputTokens: res.tokens.input,
    outputTokens: res.tokens.output,
    cachedTokens: 0,
    costKrw: res.costKrw.total,
    ms: Date.now() - t0,
    endReason: res.stopped ?? "done",
  })
  return { runId, skipped: null, result: summaryOf(res), applied }
}

/** 크론 응답에 실을 요약 — 글 id · 표본 · 만들 것은 뺀다(실행 기록에 있다) */
function summaryOf(res: RunResult): ClassifyRunOut["result"] {
  const out: Partial<RunResult> = { ...res }
  delete out.actions
  delete out.seen
  delete out.samples
  return out as ClassifyRunOut["result"]
}
