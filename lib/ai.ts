import {
  fallbackAiDraft,
  normalizeAiDraft,
  type TaskAiDraft,
  type TaskDraftSnapshot,
} from "@/lib/schemas/task-ai"
import {
  assertGeminiUsageAllowed,
  estimateGeminiTokens,
  GeminiQuotaError,
  recordGeminiUsage,
  geminiAiUsageRow,
} from "@/lib/gemini-usage"
import {
  callTimeoutMs,
  canFinalizeInTime,
  contextCause,
  fallbackAnswer,
  finalizeTimeoutMs,
  timeCause,
  timerDelayMs,
  wrapUpInstruction,
  type LoopClock,
  type ToolTraceItem,
  type WrapUpCause,
} from "@/lib/tool-loop-guard"
import { KNOWLEDGE_CATEGORIES, matchCategory } from "@/lib/knowledge-categories"

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

/**
 * 한 번의 Gemini 호출을 기다리는 한도.
 *
 * `fetch` 는 기본 타임아웃이 없다. 연결은 받고 응답하지 않는 상대를 만나면 **영원히**
 * 매달리고, 그러면 아래 재시도 루프가 첫 시도에서 멈춰 한 번도 돌지 못한다.
 * 함수는 maxDuration 까지 자리를 잡고 있다가 죽는다.
 *
 * 45초인 이유: 업무 카드 재구성 실측이 8~13초다(app/api/chat/messages 주석). 느린 꼬리를
 * 덮으면서, 그 라우트의 maxDuration 60초 안에서 한 번은 끝나거나 실패하게 둔다.
 * 시간이 지나면 다른 네트워크 오류와 같은 자리에서 잡힌다 — 조용히 매달리지만 않으면 된다.
 */
const GEMINI_TIMEOUT_MS = 45_000

/** 임베딩은 생성보다 짧다. 배치 하나가 30초를 넘으면 무언가 잘못된 것이다. */
const GEMINI_EMBED_TIMEOUT_MS = 30_000
const geminiUrl = (model: string) => `${GEMINI_API_BASE}/${model}:generateContent`

/**
 * 기본 모델. 환경변수로 뺀 이유는 **코드 배포 없이 갈아끼우기 위해서**다.
 *
 * 2026-09-21 에 gemini-2.5 계열이 「no longer available to new users」 로 닫혀 생성 호출이
 * 전부 404 였다. 모델 이름이 코드에 박혀 있어 고치려면 PR·CI·배포를 거쳐야 했다. 다음에
 * 같은 일이 나면 Vercel 환경변수 한 줄과 재배포로 끝낸다.
 *
 * 무엇을 넣을지는 bench/ 로 정한다 — 기본값을 바꿀 때는 측정부터 한다.
 */
const DEFAULT_MODEL = process.env.GEMINI_MODEL ?? "gemini-3.6-flash"
/** 싼 판정용(cardDetect). 같은 이유로 환경변수로 뺀다 */
const LITE_MODEL = process.env.GEMINI_LITE_MODEL ?? "gemini-3.5-flash-lite"

/**
 * 되살아나지 않는 실패만 사람에게 올린다 — 404(모델이 사라졌다) · 401/403(키가 죽었다).
 *
 * 재시도로 풀리는 종류가 아닌데 지금까지는 console.error 로 함수 로그에만 남았다.
 * 그래서 2026-09-21 에 모델이 닫힌 것을 하루 뒤에야 알았다(tech/gemini-data-handling.md).
 * 같은 원인은 열린 이슈 하나에 댓글로 모인다 — 호출마다 이슈가 생기면 아무도 안 본다.
 */
function escalateGeminiFailure(endpoint: string, model: string, status: number, detail: string): void {
  if (status !== 404 && status !== 401 && status !== 403) return
  const what = status === 404 ? `모델 ${model} 을 부를 수 없습니다` : "Gemini 키가 거부됐습니다"
  const line = `${what} (endpoint=${endpoint}, status=${status})`
  void (async () => {
    const { sendAlertMail } = await import("@/lib/alert-mail")
    const { fileIssue, issueFingerprint, redactForPublic } = await import("@/lib/github-issue")
    const short = detail.slice(0, 600)
    await Promise.allSettled([
      sendAlertMail(`[Omnis] ${what}`, `${line}\n\n${short}`),
      fileIssue({
        fingerprint: issueFingerprint("gemini", String(status), model),
        title: `[Omnis] ${what}`,
        body: [line, "", "```", redactForPublic(short), "```", "", "재시도로 풀리지 않는다. 모델 또는 키를 바꿔야 한다 — `GEMINI_MODEL` · `GEMINI_LITE_MODEL` 환경변수로 코드 배포 없이 바꿀 수 있다."].join("\n"),
        comment: `다시 발생: ${line}`,
      }),
    ])
  })().catch(() => {})
}

/**
 * @deprecated `TaskAiDraft`(lib/schemas/task-ai.ts)를 사용하세요. expectedResult 제거됨.
 * 외부에서 import 하지 마세요.
 */
export type TaskDraft = TaskAiDraft

function cleanCodeBlocks(text: string): string {
  return text
    .replace(/```json\s*/g, "")
    .replace(/```\s*/g, "")
    .trim()
}

export interface CallGeminiOptions {
  /** 기본은 GEMINI_MODEL(없으면 gemini-3.6-flash). 싼 판정에는 GEMINI_LITE_MODEL 을 준다 */
  model?: string
  /** 함께 보여 줄 파일 (PDF · 이미지). base64 로 인라인 전송한다 — 세금계산서 판독 등 */
  files?: { mimeType: string; data: string }[]
  /** 응답을 JSON 으로 강제한다(responseMimeType). 긴 배열에서 문자열 안 따옴표가 깨지는 것을 막는다 */
  json?: boolean
  /** 응답 JSON 스키마(responseSchema, OpenAPI 부분집합). 주면 json 도 켠다 */
  schema?: unknown
  /**
   * 생각 수준(thinkingLevel). 3.6-flash 같은 모델은 thinkingBudget: 0 을 400 으로 거절해 수준으로 준다
   * (03-relevance-filter.md, 2026-11-26 — MINIMAL 에서 생각 토큰 0)
   */
  thinkingLevel?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH"
  /** 출력 토큰 상한(기본 8192). 분류(lib/objects/classify)는 단계마다 작게 준다 */
  maxOutputTokens?: number
  /** 응답 한 번의 끝난 까닭 · 토큰 · 비용 — 실행 단위로 비용을 모으거나 잘린 응답(MAX_TOKENS)을 버릴 때 쓴다 */
  onResult?: (r: GeminiCallResult) => void
}

export interface GeminiCallResult {
  model: string
  /** STOP · MAX_TOKENS · SAFETY … (없으면 "") */
  finishReason: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  costKrw: number
}

export async function callGemini(
  prompt: string,
  endpoint: string,
  userId?: string,
  temperature = 0.3,
  opts: CallGeminiOptions = {}
): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error("GEMINI_API_KEY가 설정되지 않았습니다")
  const maxOutputTokens = opts.maxOutputTokens ?? 8192
  const model = opts.model ?? DEFAULT_MODEL
  const url = geminiUrl(model)

  await assertGeminiUsageAllowed({
    endpoint,
    userId,
    estimatedTokens: estimateGeminiTokens([prompt]) + maxOutputTokens + (opts.files?.length ?? 0) * 1_500,
  })

  const reqBody = JSON.stringify({
    contents: [{ parts: [...(opts.files ?? []).map((f) => ({ inlineData: { mimeType: f.mimeType, data: f.data } })), { text: prompt }] }],
    generationConfig: {
      temperature,
      maxOutputTokens,
      ...(opts.json || opts.schema ? { responseMimeType: "application/json" } : {}),
      ...(opts.schema ? { responseSchema: opts.schema } : {}),
      // 구조화 추출은 깊은 추론이 불필요 → thinking 비활성으로 토큰 ~50%↓ + 속도↑ + 503 회피.
      // 번역은 thinking 토큰이 maxOutputTokens 를 먹어 긴 덱의 응답이 중간에 끊겼다(2026-09-08).
      // 그렇다고 0 으로 끄면 "현장" 을 "現場" 로 쓰는 오역이 고정돼, 작은 예산만 준다.
      ...(endpoint === "structureTask"
        ? { thinkingConfig: { thinkingBudget: 0 } }
        : endpoint.startsWith("websiteTranslate") || endpoint.startsWith("column")
          ? // 칼럼 키워드는 헤드라인 200여 건을 읽고 긴 배열을 쓴다. 예산을 안 주면 생각이
            // maxOutputTokens 를 먹어 배열이 중간에 끊겼다(2026-10-16, 3회 연속)
            { thinkingConfig: { thinkingBudget: 1024 } }
          : {}),
      ...(opts.thinkingLevel ? { thinkingConfig: { thinkingLevel: opts.thinkingLevel } } : {}),
    },
  })
  // 503(모델 과부하)·일시적 429(rate, spend cap 제외)는 재시도. spend cap 429는 즉시 중단.
  let res: Response | undefined
  let lastErr = ""
  const MAX_ATTEMPTS = 8
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    res = await fetch(`${url}?key=${apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: reqBody,
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
    })
    if (res.ok) break
    lastErr = await res.text()
    const transient = res.status === 503 || (res.status === 429 && !/spend(ing)? cap/i.test(lastErr))
    if (!transient || attempt === MAX_ATTEMPTS - 1) {
      escalateGeminiFailure(endpoint, model, res.status, lastErr)
      throw new Error(`Gemini API 오류 (${endpoint}): ${res.status} ${lastErr}`)
    }
    await new Promise((r) => setTimeout(r, Math.min(2000 * (attempt + 1), 9000)))
  }
  if (!res || !res.ok) throw new Error(`Gemini API 오류 (${endpoint}): ${lastErr}`)

  const data = await res.json()
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? ""
  const usage = data.usageMetadata
  if (opts.onResult) {
    const row = geminiAiUsageRow({
      endpoint,
      model,
      promptTokens: usage?.promptTokenCount ?? 0,
      candidateTokens: usage?.candidatesTokenCount ?? 0,
      totalTokens: usage?.totalTokenCount ?? 0,
      cachedTokens: usage?.cachedContentTokenCount ?? 0,
    })
    opts.onResult({
      model,
      finishReason: String(data.candidates?.[0]?.finishReason ?? ""),
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cachedTokens: row.cachedInputTokens,
      costKrw: Number(row.costKrw),
    })
  }

  if (usage) {
    try {
      await recordGeminiUsage({
        endpoint,
        promptTokens: usage.promptTokenCount ?? 0,
        candidateTokens: usage.candidatesTokenCount ?? 0,
        totalTokens: usage.totalTokenCount ?? 0,
        userId,
        model,
        cachedTokens: usage.cachedContentTokenCount ?? 0,
      })
    } catch (err) {
      console.error("[gemini-usage] 사용량 기록 실패", { endpoint, userId, err })
    }
  } else {
    console.warn("[gemini-usage] Gemini 응답에 usageMetadata가 없습니다", { endpoint, userId })
  }

  return cleanCodeBlocks(text)
}

export async function structureTask(
  messages: string[],
  context?: {
    projects: { id: string; name: string; productName: string | null }[]
    products: { id: string; name: string }[]
    members?: { id: string; name: string }[]
  },
  userId?: string
): Promise<TaskAiDraft> {
  const projectSection = context?.projects?.length
    ? `\n기존 프로젝트 목록 (가장 적합한 프로젝트의 ID를 projectId에 지정, 없으면 null):\n${context.projects.map((p) => `- ${p.id}: ${p.name}${p.productName ? ` (${p.productName})` : ""}`).join("\n")}`
    : ""

  const productSection = context?.products?.length
    ? `\n제품 목록 (이 업무와 가장 관련 있는 제품의 ID를 productId에 지정, 없으면 null):\n${context.products.map((p) => `- ${p.id}: ${p.name}`).join("\n")}`
    : ""

  const memberSection = context?.members?.length
    ? `\n팀원 목록 (메시지의 담당자를 아래 정식 이름으로 매핑해 ownerHints 배열에 지정):\n${context.members.map((m) => `- ${m.name}`).join("\n")}`
    : ""

  const today = new Date().toISOString().slice(0, 10)
  const prompt = `다음 채팅 메시지들은 관리자가 작업자에게 내린 업무 지시입니다.
이 메시지들을 분석하여 아래 JSON 형식으로 구조화해주세요.

규칙:
- name: 업무를 한 줄로 요약 (15자 이내)
- background: 업무의 배경이나 맥락 (2-3문장)
- checklist: 수행해야 할 단계들 (2-5개, 각 항목은 짧게)
- projectId: 기존 프로젝트 목록 중 가장 적합한 프로젝트의 ID. 적합한 기존 프로젝트가 없으면 null.
- newProject: 기존 프로젝트 목록에 없는 프로젝트·고객사·캠페인 이름이 메시지에 명시되어 있거나, 이 업무가 새로운 프로젝트로 묶여야 할 때 신규 프로젝트를 객체로 제안. 그렇지 않으면 null.
  형식: { "name": "프로젝트명(20자 이내)", "purpose": "프로젝트 목적 1-2문장", "goal": "프로젝트 목표 1문장" }
  주의: projectId와 newProject는 동시에 채우지 마세요. 둘 중 하나만 사용하세요.
- productId: 제품 목록 중 가장 관련 있는 제품의 ID (없으면 null)
- newProduct: 제품 목록에 없는 제품·소재·물질 이름이 메시지에 명시되어 있으면 신규 제품을 객체로 제안. 형식: { "name": "제품명" }. 그렇지 않으면 null.
  주의: productId와 newProduct는 동시에 채우지 마세요. 둘 중 하나만 사용하세요.
- priority: 메시지에서 추정한 우선순위 ("LOW" | "NORMAL" | "HIGH" 중 하나, 명확치 않으면 생략)
- ownerHints: 메시지에서 언급된 담당자 **이름 배열**. 존칭("우창님")·약칭("우창")이 쓰였어도 팀원 목록의 정식 이름으로 변환(예: "우창님" → "정우창"). 여러 명에게 지시했으면 모두 넣으세요(예: "인턴들 각자 제출해주세요" → 해당 인턴 전원). 언급이 없으면 빈 배열 []
- deadlineHint: 마감일 힌트. ISO 날짜(YYYY-MM-DD) 또는 한국어 상대표현("오늘"·"내일"·"이번 주 금요일" 등). 명시 없으면 생략. 오늘은 ${today} 입니다.
${projectSection}
${productSection}
${memberSection}

메시지가 리스트 형태이면 각 항목을 체크리스트로 추출하세요.
priority/ownerHints/deadlineHint는 메시지에서 명확히 추론 가능할 때만 채우세요. 추측하지 말고 생략하세요.
체크리스트는 담당자별로 쪼개지 마세요. 한 업무에 목록 하나입니다 — 여러 명이 맡아도 같은 목록을 함께 봅니다.

반드시 JSON만 반환하세요. 마크다운 코드블록 없이 순수 JSON만 반환하세요.

메시지:
${messages.join("\n")}

JSON:`

  const raw = await callGemini(prompt, "structureTask", userId)

  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/)
    if (!jsonMatch) throw new Error("JSON 파싱 실패")
    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>
    return normalizeAiDraft(parsed)
  } catch (err) {
    console.error("[ai/structureTask] 응답 파싱 실패, fallback 사용", { userId, err })
    return fallbackAiDraft(messages)
  }
}

/**
 * 이미 만들어진 업무 초안을 자연어 지시로 고친다.
 *
 * structureTask 와 목적이 다르다: 저쪽은 원문에서 처음 뽑는 일이고,
 * 이쪽은 **이미 화면에 있는 값을 손보는** 일이다. 같은 프롬프트를 쓰면
 * AI가 초안을 무시하고 처음부터 다시 뽑아, 사용자가 손댄 값이 되돌아간다.
 * 그래서 "지시가 닿지 않은 값은 그대로 두라"는 규칙을 프롬프트에 못 박는다.
 */
export async function reviseTaskDraft(
  current: TaskDraftSnapshot,
  instruction: string,
  context?: {
    projects: { id: string; name: string; productName: string | null }[]
    products: { id: string; name: string }[]
    members?: { id: string; name: string }[]
  },
  userId?: string
): Promise<TaskAiDraft> {
  const projectSection = context?.projects?.length
    ? `\n기존 프로젝트 목록 (지시가 프로젝트를 바꾸라고 하면 여기서 골라 projectId에 지정):\n${context.projects.map((p) => `- ${p.id}: ${p.name}${p.productName ? ` (${p.productName})` : ""}`).join("\n")}`
    : ""
  const productSection = context?.products?.length
    ? `\n제품 목록:\n${context.products.map((p) => `- ${p.id}: ${p.name}`).join("\n")}`
    : ""
  const memberSection = context?.members?.length
    ? `\n팀원 목록 (담당자는 아래 정식 이름 중 하나로 ownerHint에 지정):\n${context.members.map((m) => `- ${m.name}`).join("\n")}`
    : ""

  const today = new Date().toISOString().slice(0, 10)
  const prompt = `아래는 사용자가 작성 중인 업무 카드 초안입니다.
사용자가 말로 수정을 지시했습니다. 지시대로 고친 **전체 초안**을 JSON으로 반환하세요.

가장 중요한 규칙:
- 지시가 언급하지 않은 항목은 현재 값을 **그대로** 유지하세요. 임의로 다시 쓰거나 지우지 마세요.
- 지시가 언급한 항목만 바꾸세요.
- 지시가 모호하면 현재 값을 유지하세요. 추측해서 바꾸지 마세요.

현재 초안:
- name: ${current.name || "(비어 있음)"}
- background: ${current.background || "(비어 있음)"}
- checklist: ${current.checklist.length ? current.checklist.map((c, i) => `${i + 1}) ${c}`).join(" ") : "(없음)"}
- 담당자: ${current.ownerName ?? "(미정)"}
- 마감: ${current.deadline ?? "(없음)"}
- 프로젝트: ${current.projectName ?? "(없음)"}
- 제품: ${current.productName ?? "(없음)"}
- 우선순위: ${current.priority ?? "(미지정)"}

사용자 수정 지시:
"""
${instruction}
"""

반환 형식(구조화와 동일):
- name: 업무 한 줄 요약(15자 이내)
- background: 배경 2-3문장
- checklist: 단계 배열(문자열)
- projectId: 기존 프로젝트 ID 또는 null
- newProject: 목록에 없는 프로젝트를 새로 만들라는 지시일 때만 { "name", "purpose", "goal" }, 아니면 null
- productId: 제품 ID 또는 null
- newProduct: 목록에 없는 제품일 때만 { "name" }, 아니면 null
- priority: "LOW" | "NORMAL" | "HIGH"
- ownerHint: 담당자 정식 이름
- deadlineHint: ISO(YYYY-MM-DD) 또는 한국어 상대표현. 오늘은 ${today} 입니다.
${projectSection}
${productSection}
${memberSection}

반드시 JSON만 반환하세요. 마크다운 코드블록 없이 순수 JSON만 반환하세요.

JSON:`

  const raw = await callGemini(prompt, "reviseTaskDraft", userId)

  const jsonMatch = raw.match(/\{[\s\S]*\}/)
  if (!jsonMatch) throw new Error("AI 응답에서 JSON을 찾지 못했습니다")
  return normalizeAiDraft(JSON.parse(jsonMatch[0]) as Record<string, unknown>)
}

export interface MentionIntent {
  action: "complete" | "pause" | "resume" | "add_checklist" | "modify" | "modify_overview" | "info" | "none"
  summary: string
  modifyTarget?: string
  modifyTo?: string
  overviewField?: "background" | "expectedResult"
  overviewValue?: string
}

export async function classifyMention(
  taskName: string,
  message: string,
  checklists: { id: string; name: string; done: boolean }[] = [],
  userId?: string
): Promise<MentionIntent> {
  const checklistContext = checklists.length > 0
    ? `\n\n현재 체크리스트:\n${checklists.map((c, i) => `${i + 1}. [${c.done ? "x" : " "}] ${c.name}`).join("\n")}`
    : ""

  const prompt = `업무 관리 시스템에서 사용자가 특정 업무를 멘션하며 보낸 채팅 메시지입니다.
이 메시지의 의도를 분류해주세요.

업무명: ${taskName}
메시지: ${message}${checklistContext}

의도 분류:
- "complete": 업무 전체 완료 또는 최종 승인 (예: "완료했습니다", "다 했어요", "완료!", "완벽합니다!", "수고했어요!", "이대로 진행하겠습니다", "전부 확인했습니다", "최종본으로 제출하겠습니다")
- "pause": 업무 중지/보류 (예: "잠깐 멈춰", "보류")
- "resume": 업무 재개/시작 (예: "다시 시작", "진행해")
- "modify": 기존 체크리스트 항목의 수정/정정 (예: "사이즈 A1으로 정정이래요", "색상 빨간색으로 바꿔"). 체크리스트에서 특정 값을 다른 값으로 바꾸는 경우.
- "modify_overview": 업무 개요(배경, 기대결과)의 수정 (예: "배경에 추가로 이건 급한 건이야", "기대결과를 보고서 제출로 바꿔줘"). 업무 자체의 설명을 바꾸는 경우.
- "add_checklist": 새로운 추가 지시 (예: "이것도 해주세요", "추가로 확인해줘"). 기존 항목 수정이 아닌 새 항목 추가.
- "info": 정보 공유/질문 (예: "진행상황 어때?")
- "none": 분류 불가

응답 JSON:
- action: 위 분류 중 하나
- summary: 핵심 내용 짧게 요약 (add_checklist일 때 새 항목명)
- modifyTarget: modify일 때, 수정 대상 체크리스트 항목의 원문 (체크리스트에서 가장 관련 있는 항목을 정확히 복사)
- modifyTo: modify일 때, 수정된 새 내용
- overviewField: modify_overview일 때, "background" 또는 "expectedResult"
- overviewValue: modify_overview일 때, 새 내용

반드시 JSON만 반환. 마크다운 코드블록 없이 순수 JSON만.`

  try {
    const raw = await callGemini(prompt, "classifyMention", userId)
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) return { action: "none", summary: "" }
    return JSON.parse(match[0]) as MentionIntent
  } catch (err) {
    console.error("[ai/classifyMention] 분류 실패", { taskName, userId, err })
    return { action: "none", summary: "" }
  }
}

export interface TaskRebuildResult {
  action: "complete" | "pause" | "resume" | "rebuild" | "info" | "none"
  name?: string
  background?: string
  expectedResult?: string
  checklist?: { name: string; done: boolean }[]
  priority?: "LOW" | "NORMAL" | "HIGH"
  statusLabel?: string
}

export async function rebuildTask(
  taskName: string,
  background: string | null,
  expectedResult: string | null,
  checklists: { name: string; done: boolean }[],
  allMessages: { author: string; content: string; files?: string[] }[],
  userId?: string
): Promise<TaskRebuildResult> {
  const messagesText = allMessages
    .map((m) => {
      let line = `${m.author}: ${m.content}`
      if (m.files && m.files.length > 0) line += `\n  [첨부: ${m.files.join(", ")}]`
      return line
    })
    .join("\n")

  const checklistText = checklists
    .map((c, i) => `${i + 1}. [${c.done ? "x" : " "}] ${c.name}`)
    .join("\n")

  const prompt = `업무 관리 시스템에서 특정 업무에 대한 모든 대화 기록입니다.
이 대화를 종합 분석하여 업무 카드를 재구성해주세요.

## 현재 업무 정보
업무명: ${taskName}
배경: ${background || "(없음)"}
기대결과: ${expectedResult || "(없음)"}
체크리스트:
${checklistText || "(없음)"}

## 전체 대화 기록 (시간순)
${messagesText}

## 지시사항

위 대화를 종합하여 다음을 판단하세요:

1. 마지막 메시지의 핵심 의도:
   - "complete": 업무 전체가 완료되었음을 선언하거나 최종 승인하는 경우
     * 명시적 완료: "이 업무 전부 끝났습니다", "전체 완료", "모두 완료했습니다"
     * 감탄/승인형: "완료!", "완벽합니다!", "수고했어요!" (업무 완료에 대한 최종 반응)
     * 확인 후 최종 처리: "전부 확인했습니다", "이대로 진행하겠습니다", "최종본으로 제출하겠습니다"
     * 관리자가 결과물 최종 OK 후 다음 지시 포함: "완료! 인쇄 발주 진행해주세요" → 현재 업무는 "complete", 뒤의 지시는 별개 업무로 무시. 현재 업무 완료 판정 우선.
   - "pause": 업무 중지/보류 (예: "잠깐 멈춰", "보류해")
   - "resume": 업무 재개 (예: "다시 시작", "진행해")
   - "rebuild": 업무 카드 변경이 필요한 모든 경우. 다음 중 하나라도 해당하면 rebuild:
     * 체크리스트 항목 추가 (예: "이것도 해줘", "추가로 확인해")
     * 체크리스트 항목 수정 (예: "사이즈 A1으로 정정", "색상 변경")
     * 체크리스트 항목 완료 보고 (예: "오타 수정했어", "확인 완료했어", "다 했어")
     * 배경/기대결과 변경
     * 새로운 요구사항 추가
   - "info": 정보 공유/질문, 변경 불필요 (예: "진행상황 어때?", "참고로 알려줘")
   - "none": 업무와 무관한 대화

중요:
- "~했어", "~완료했어", "~수정했어" 같은 단순 진행 보고는 특정 작업의 진행 보고이므로 "rebuild"로 판단하고 해당 체크리스트 항목의 done을 true로 변경하세요.
- 단, "완료!", "완벽합니다!", "수고했어요!", "이대로 진행하겠습니다", "전부 확인했습니다", "최종본으로 제출하겠습니다" 처럼 업무 전체에 대한 최종 승인/완료 표현은 "complete"로 판단하세요.
- 마지막 메시지 직전에 상대방이 "최종 확인 부탁드립니다", "전 항목 완료했습니다" 등의 완료 보고를 했고, 마지막 메시지가 이에 대한 승인 표현이면 "complete"로 판단하세요.
- ★ 수행자가 업무 '전체'를 끝내고 마무리를 선언하는 표현은 반드시 "complete": "업무 마무리하겠습니다", "업무 마치겠습니다/마칩니다", "업무 완료합니다", "작업 다 끝냈습니다", "이상으로 마무리합니다", "최종 완료했습니다", "모두 반영해서 완료했습니다". (특정 체크리스트 항목 하나만 끝낸 진행보고와 구분: 메시지가 업무 전반의 종료/마무리를 뜻하면 complete)
- 절대 규칙: 마지막 메시지에 "완료!"(느낌표) 또는 "마무리하겠습니다"·"업무 완료"·"마치겠습니다"가 있으면 action은 반드시 "complete". 뒤에 어떤 추가 지시가 붙더라도 예외 없음.

2. action이 "rebuild"인 경우, 모든 대화를 종합하여 업무 카드를 재구성:
   - name: 업무명 (변경 필요 시만, 아니면 현재 업무명 유지)
   - background: 업무 배경 (대화에서 드러난 전체 맥락 반영)
   - expectedResult: 기대 결과 (최신 요구사항 반영)
   - checklist: 체크리스트 전체를 반환 (기존 항목 유지 + 대화에서 추가/수정/완료된 내용 반영)
     * 대화에서 "~했어", "~완료" 언급된 항목은 done: true
     * 대화에서 추가 요청된 항목은 새로 추가 (done: false)
     * 대화에서 수정 요청된 항목은 내용 변경
     * 언급되지 않은 기존 항목은 현재 done 상태 유지

반드시 아래 정확한 키 이름으로 JSON만 반환하세요. 다른 키 이름 사용 금지.
정확한 형식: {"action": "rebuild", "name": "업무명", "background": "배경", "expectedResult": "기대결과", "checklist": [{"name": "항목명", "done": true}], "priority": "HIGH"}
- action 키 필수 (last_message_intent 등 다른 키 금지)
- 체크리스트 항목은 name 키 필수 (description 등 다른 키 금지)
- priority: 대화에서 추가 요구·재작업·긴급 피드백이 있으면 우선순위를 한 단계 올려 반영("LOW"→"NORMAL"→"HIGH"). 변화 없으면 생략. 추측 금지.
- checklist: 피드백으로 새 할 일이 생기면 기존 항목 유지 + 새 항목 추가, 새로 생긴 항목은 done:false`

  try {
    const raw = await callGemini(prompt, "rebuildTask", userId, 0)
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) return { action: "none" }
    const parsed = JSON.parse(match[0])

    // Gemini가 다른 키 이름을 사용할 수 있으므로 정규화
    const action = parsed.action || parsed.last_message_intent || parsed.intent || "none"
    const checklist = parsed.checklist?.map((c: Record<string, unknown>) => ({
      name: (c.name || c.description || c.item || "") as string,
      done: !!c.done,
    }))

    return {
      action,
      name: parsed.name,
      background: parsed.background,
      expectedResult: parsed.expectedResult || parsed.expected_result,
      checklist,
      priority: parsed.priority,
      statusLabel: parsed.statusLabel,
    } as TaskRebuildResult
  } catch (err) {
    console.error("[ai/rebuildTask] 재구성 실패", { taskName, userId, err })
    return { action: "none" }
  }
}

export async function generateWeeklyReport(
  tasks: { name: string; status: string }[],
  userId?: string
): Promise<string> {
  const prompt = `다음은 이번 주 업무 목록입니다. 주간 업무보고 초안을 작성해주세요.

형식:
## 금주 실적
- 업무1: 결과 요약
- 업무2: 결과 요약

업무 목록:
${tasks.map((t) => `- ${t.name} (${t.status})`).join("\n")}

보고서:`

  return callGemini(prompt, "weeklyReport", userId)
}

// ─── 임베딩 (벡터 검색용) ────────────────────────────────

const GEMINI_EMBED_MODEL = "gemini-embedding-001"
const GEMINI_BATCH_EMBED_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_EMBED_MODEL}:batchEmbedContents`

/** 임베딩 차원. 마이그레이션의 vector(768) 및 EmbeddingChunk 스키마와 일치해야 함. */
export const EMBEDDING_DIM = 768

/** Gemini batchEmbedContents 1회 요청당 최대 텍스트 수 */
const EMBED_BATCH_SIZE = 100

/** 임베딩 입력 길이 상한 (모델 토큰 한도 보호) */
const MAX_EMBED_CHARS = 8000

export type EmbedTaskType = "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY"

function l2normalize(v: number[]): number[] {
  let norm = 0
  for (const x of v) norm += x * x
  norm = Math.sqrt(norm)
  if (norm === 0) return v
  return v.map((x) => x / norm)
}

/**
 * 텍스트 배열을 Gemini 임베딩 벡터로 변환한다.
 * - taskType: 저장용 청크는 RETRIEVAL_DOCUMENT, 검색 질의는 RETRIEVAL_QUERY
 * - 768차원으로 truncate 후 L2 정규화 (코사인 유사도용)
 */
export async function embedTexts(
  texts: string[],
  taskType: EmbedTaskType,
  userId?: string,
  /**
   * recordInBackground — 사용량 기록(DB 쓰기)을 기다리지 않고 돌려준다. 한도 확인은 그대로 먼저 한다.
   * 질문 경로의 질문 임베딩처럼 시간 예산이 짧은 곳에서 쓴다(기록은 같은 요청이 이어지는 동안 끝난다)
   */
  opts: { recordInBackground?: boolean } = {}
): Promise<number[][]> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error("GEMINI_API_KEY가 설정되지 않았습니다")
  if (texts.length === 0) return []

  const out: number[][] = []
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE)
    const endpoint = `embedTexts.${taskType}`
    await assertGeminiUsageAllowed({
      endpoint,
      userId,
      estimatedTokens: estimateGeminiTokens(batch),
    })
    const res = await fetch(`${GEMINI_BATCH_EMBED_URL}?key=${apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(GEMINI_EMBED_TIMEOUT_MS),
      body: JSON.stringify({
        requests: batch.map((text) => ({
          model: `models/${GEMINI_EMBED_MODEL}`,
          content: { parts: [{ text: text.slice(0, MAX_EMBED_CHARS) }] },
          taskType,
          outputDimensionality: EMBEDDING_DIM,
        })),
      }),
    })

    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Gemini 임베딩 API 오류 (${taskType}): ${res.status} ${err}`)
    }

    const data = await res.json()
    const embeddings = data.embeddings as { values: number[] }[] | undefined
    if (!embeddings || embeddings.length !== batch.length) {
      throw new Error("Gemini 임베딩 응답 형식 오류")
    }

    const record = async () => {
      const usage = data.usageMetadata
      if (usage) {
        try {
          await recordGeminiUsage({
            endpoint,
            promptTokens: usage.promptTokenCount ?? usage.totalTokenCount ?? 0,
            candidateTokens: 0,
            totalTokens: usage.totalTokenCount ?? usage.promptTokenCount ?? 0,
            userId,
            model: GEMINI_EMBED_MODEL,
          })
        } catch (err) {
          console.error("[gemini-usage] 임베딩 사용량 기록 실패", { endpoint, userId, err })
        }
      } else {
        const estimated = estimateGeminiTokens(batch)
        try {
          await recordGeminiUsage({
            endpoint,
            promptTokens: estimated,
            candidateTokens: 0,
            totalTokens: estimated,
            userId,
            model: GEMINI_EMBED_MODEL,
          })
        } catch (err) {
          console.error("[gemini-usage] 임베딩 추정 사용량 기록 실패", { endpoint, userId, err })
        }
      }
    }
    if (opts.recordInBackground) void record()
    else await record()

    for (const e of embeddings) out.push(l2normalize(e.values))
  }
  return out
}

// ─── 옴니스 RAG 답변 ─────────────────────────────────────

/**
 * 검색된 청크를 근거로 질문에 답한다 (RAG의 generation 단계).
 * chunks가 비어 있으면 Gemini를 호출하지 않고 안내 메시지를 반환한다.
 */
export async function answerWithOmnis(
  question: string,
  chunks: { title: string; content: string; sourceLabel: string }[],
  taskOverview?: string,
  userId?: string
): Promise<string> {
  if (chunks.length === 0 && !taskOverview) {
    return "참고할 만한 사내 자료를 찾지 못했어요. 질문을 더 구체적으로 바꾸거나, 옴니스 카드에 관련 내용을 추가해 주세요."
  }
  return callGemini(buildOmnisAnswerPrompt(question, chunks, taskOverview), "omnisAsk", userId, 0.3)
}

/**
 * 옴니스 답변 프롬프트 본문. answerWithOmnis 와 bench/ 가 같은 문장을 쓴다 —
 * 벤치마크가 프로덕션과 다른 프롬프트를 재면 비교가 무의미해서 여기서만 만든다.
 */
export function buildOmnisAnswerPrompt(
  question: string,
  chunks: { title: string; content: string; sourceLabel: string }[],
  taskOverview?: string
): string {
  const references =
    chunks.length > 0
      ? chunks
          .map((c, i) => `[${i + 1}] (${c.sourceLabel} · ${c.title})\n${c.content}`)
          .join("\n\n")
      : "(검색된 문서 없음)"

  // 이 블록에는 업무만이 아니라 지식재산권·CRM 현황도 함께 들어온다.
  // "업무 현황" 이라고만 소개하면 모델이 나머지를 자기 소관이 아니라고 보고
  // "관련 내용을 찾지 못했습니다" 로 답한다 — 자료는 줬는데 안 읽는 셈이다.
  const overviewSection = taskOverview
    ? `\n\n[현황 자료 — 업무 · 지식재산권 · 고객/견적/재고의 현재 전량]\n${taskOverview}`
    : ""

  const today = new Date().toISOString().slice(0, 10)
  return `당신은 HADD Science의 사내 지식 비서 "옴니스"입니다.
오늘 날짜는 ${today}입니다.
아래 [참고 자료]와 [현황 자료]를 근거로 직원의 질문에 답하세요.

규칙:
- 주어진 자료에 있는 내용만 사용하세요. 답할 수 없으면 추측하지 말고 "관련 내용을 찾지 못했습니다"라고만 답하세요.
- [참고 자료]를 근거로 쓰면 문장 끝에 [1], [2]처럼 번호를 표기하세요. [현황 자료]를 근거로 할 때는 번호 표기가 필요 없습니다.
- [현황 자료]는 검색 결과가 아니라 **현재 전량**입니다. 업무·마감일·지연·진행 상태, 상표·특허, 원료 재고·견적·샘플요청·거래 기관을 묻는 질문은 이 자료를 근거로 하나도 빠뜨리지 말고 모두 답하세요.
- 재고·금액·건수는 [현황 자료]에 적힌 값을 그대로 쓰세요. 직접 더하거나 어림하지 마세요.
- "지연된 업무"는 마감일이 오늘보다 이전인데 아직 완료되지 않은 업무입니다. 해당 업무를 전부 나열하세요.
- 한국어로 간결하고 명확하게 답하세요. 항목이 여러 개면 마크다운 목록이나 표를 쓰세요.

[참고 자료]
${references}${overviewSection}

[질문]
${question}

[답변]`
}

// ─── 함수 호출 루프 (도구 라우팅) ────────────────────────────────
//
// 옴니스 질문을 "검색 top-K + 현황 전량" 대신 모델이 도구를 골라 부르는 루프로 푼다.
// 벤치(2026-09-09, mydocs/working/2026-09-09-benchmark-round1.md)에서 이 방식이 10문항 만점,
// 질문당 8원, 4.9초로 현행(1.6점 · 15.8원 · 7.9초)을 앞섰다. JSON 프로토콜 대신 Gemini
// 네이티브 함수 호출을 쓴다 — 벤치에서 산문으로 새던 실패를 없애기 위해서다.

export interface GeminiFunctionDeclaration {
  name: string
  description: string
  parameters?: Record<string, unknown>
}

/** Gemini functionDeclarations 가 아는 스키마 칸(OpenAPI 부분집합). 나머지는 보내면 요청 전체가 400 이다 */
const GEMINI_SCHEMA_KEYS = new Set([
  "type", "format", "title", "description", "nullable", "enum", "properties", "required", "items",
  "minItems", "maxItems", "minimum", "maximum", "minLength", "maxLength", "pattern", "anyOf", "default", "example", "propertyOrdering",
])

/**
 * 도구 입력 스키마(JSON Schema, MCP 와 같이 쓴다)를 Gemini 가 받는 모양으로 줄인다 —
 * 모르는 칸(additionalProperties · $schema …)은 빼고, 문자열이 아닌 enum 은 설명으로 옮긴다.
 * 도구 하나의 칸 하나 때문에 질문 경로 전체가 400 이 났다(2026-11-26: website_stats enum, set_ai_budget additionalProperties).
 */
export function geminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(geminiSchema)
  if (!node || typeof node !== "object") return node
  const src = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(src)) {
    if (!GEMINI_SCHEMA_KEYS.has(k)) continue
    if (k === "properties" && v && typeof v === "object") {
      out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([name, sub]) => [name, geminiSchema(sub)]))
    } else if (k === "enum" && Array.isArray(v) && v.some((x) => typeof x !== "string")) {
      const desc = typeof src.description === "string" ? `${src.description} ` : ""
      out.description = `${desc}(${v.map(String).join(" · ")} 중 하나)`
    } else if (k === "items" || k === "anyOf") {
      out[k] = geminiSchema(v)
    } else if (k !== "description" || !("description" in out)) {
      out[k] = v
    }
  }
  return out
}

export interface GeminiToolCall {
  name: string
  args: Record<string, unknown>
}

export interface ToolLoopUsage {
  promptTokens: number
  candidateTokens: number
  thinkingTokens: number
  cachedTokens: number
}

export interface ToolLoopResult {
  text: string
  usage: ToolLoopUsage
  /** 모델 호출 횟수 */
  calls: number
  /** 도구 호출 자취 */
  trace: { step: number; tool: string; args: Record<string, unknown>; resultChars: number; ms: number }[]
  /** 모델 호출에 걸린 시간 합계(ms) · 도구 실행 시간 합계(ms) */
  llmMs: number
  toolMs: number
  /**
   * 시간 · 컨텍스트 · 예산에 가까워 도구를 끊고 마무리했으면 그 까닭. 답(text)은 그래도 채워 돌려준다 —
   * 마무리 호출이 답을 만들었으면 "model", 그것도 못 해 찾은 결과를 그대로 묶었으면 "raw"
   */
  wrappedUp?: { cause: WrapUpCause; by: "model" | "raw" }
  /** 이 실행의 비용(원, 요금표 환산 — AiUsage 와 같은 계산) */
  costKrw: number
}

export interface ToolLoopOptions {
  model?: string
  /** 2.5 계열은 budget(0 = 끔), 3.x 계열은 level */
  thinking?: { budget?: number; level?: "minimal" | "low" | "medium" | "high" }
  temperature?: number
  endpoint?: string
  userId?: string
  /** 이번 질문 앞의 대화(오래된 것 → 최근). user 로 시작해 model 로 끝나고 번갈아 와야 한다 — lib/omnis-history.ts 가 맞춘다 */
  history?: { role: "user" | "model"; text: string }[]
  /**
   * 이 시각(Date.now 기준 ms)까지 답을 돌려줘야 한다 — 부르는 라우트의 maxDuration 에서 저장 몫을 뺀 값.
   * 다음 단계와 마무리 호출을 할 시간이 남지 않으면 도구를 끊고 마무리한다. 단계 수로는 자르지 않는다
   */
  deadlineAt?: number
  /** 모델의 컨텍스트 창(토큰). 보낼 프롬프트가 그 85% 에 닿으면 마무리한다. 기본은 Gemini 3 계열 1,048,576 */
  contextTokens?: number
  /**
   * 지금 더 쓸 수 있는 돈(원) — 사람별 · 회사 예산에서 남은 것(lib/ai-budget.ts budgetLeftFor). 두 번째 호출부터 매번 묻는다.
   * 「다음 호출 + 마무리 호출」 몫(방금 호출 비용의 2배)이 남지 않으면 그때까지 찾은 결과로 마무리한다. 실행당 상한은 두지 않는다
   */
  budgetLeftKrw?: () => Promise<number>
}

const GEMINI_CONTEXT_TOKENS = 1_048_576
const TOOL_RESULT_MAX_CHARS = 12_000

type GeminiPart = Record<string, unknown> & {
  text?: string
  thought?: boolean
  functionCall?: { name: string; args?: Record<string, unknown> }
}

/**
 * 시스템 지시 + 도구 목록으로 질문을 풀 때까지 모델과 도구를 번갈아 부른다.
 * 도구 실행은 호출자가 준다(runTool). 모델이 낸 parts 는 thoughtSignature 까지 그대로 되돌려 보낸다 —
 * Gemini 3 는 함수 호출 뒤 그 서명이 없으면 거절한다.
 *
 * 단계 수 상한은 두지 않는다. 대신 실제 제약에 닿기 직전에 멈춘다(lib/tool-loop-guard.ts):
 * - 시간: deadlineAt 까지 「다음 단계 + 마무리 호출」 몫이 남지 않으면
 * - 컨텍스트: 보낼 프롬프트가 contextTokens 의 85% 에 닿으면
 * - 예산: 「이번 호출 + 마무리 호출」 을 하면 일일 한도를 넘게 되면
 * 멈출 때는 도구를 끈 마무리 호출로 그때까지 찾은 결과로 답하고, 못 찾은 항목은 「못 찾음」 으로 적게 한다.
 * 마무리 호출도 못 하면 찾은 결과를 그대로 묶어 돌려준다 — 빈 답으로 버리지 않는다.
 */
export async function runGeminiToolLoop(
  system: string,
  question: string,
  tools: GeminiFunctionDeclaration[],
  runTool: (call: GeminiToolCall) => Promise<string>,
  opts: ToolLoopOptions = {}
): Promise<ToolLoopResult> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error("GEMINI_API_KEY가 설정되지 않았습니다")
  const model = opts.model ?? "gemini-3.8-flash"
  const endpoint = opts.endpoint ?? "toolLoop"
  const contextTokens = opts.contextTokens ?? GEMINI_CONTEXT_TOKENS
  const generationConfig: Record<string, unknown> = { temperature: opts.temperature ?? 0.2, maxOutputTokens: 4096 }
  if (opts.thinking?.budget !== undefined) generationConfig.thinkingConfig = { thinkingBudget: opts.thinking.budget }
  else if (opts.thinking?.level) generationConfig.thinkingConfig = { thinkingLevel: opts.thinking.level.toUpperCase() }
  const declarations = tools.map((t) => (t.parameters ? { ...t, parameters: geminiSchema(t.parameters) as Record<string, unknown> } : t))

  const contents: { role: "user" | "model"; parts: GeminiPart[] }[] = [
    ...(opts.history ?? []).map((h) => ({ role: h.role, parts: [{ text: h.text }] as GeminiPart[] })),
    { role: "user", parts: [{ text: question }] },
  ]
  const usage: ToolLoopUsage = { promptTokens: 0, candidateTokens: 0, thinkingTokens: 0, cachedTokens: 0 }
  const trace: ToolLoopResult["trace"] = []
  const found: ToolTraceItem[] = []
  let calls = 0
  let llmMs = 0
  let toolMs = 0
  let maxLlmMs = 0
  let maxToolTurnMs = 0
  let costKrw = 0
  let lastCallKrw = 0
  const clock = (): LoopClock => ({ now: Date.now(), deadlineAt: opts.deadlineAt, maxLlmMs, maxToolTurnMs })
  const done = (text: string, extra: Partial<ToolLoopResult> = {}): ToolLoopResult =>
    ({ text, usage, calls, trace, llmMs: Math.round(llmMs), toolMs: Math.round(toolMs), costKrw: Math.round(costKrw * 10_000) / 10_000, ...extra })

  const bodyOf = (mode: "AUTO" | "NONE") => JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents,
    tools: [{ functionDeclarations: declarations }],
    toolConfig: { functionCallingConfig: { mode } },
    generationConfig,
  })

  /** 모델 한 번. 일시 오류(503 · 429)는 다시 시도한다 */
  const callModel = async (body: string, timeoutMs: number): Promise<GeminiPart[]> => {
    const t0 = performance.now()
    // AbortSignal.timeout 은 정수만 받는다(소수면 RangeError). 부르는 쪽이 남은 시간 없음(null)을 먼저 거르므로 여기 값은 늘 양수다
    const signalMs = timerDelayMs(timeoutMs) ?? GEMINI_TIMEOUT_MS
    let res: Response | undefined
    let lastErr = ""
    for (let attempt = 0; attempt < 6; attempt++) {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(signalMs),
      })
      if (res.ok) break
      lastErr = await res.text()
      const transient = res.status === 503 || (res.status === 429 && !/spend(ing)? cap/i.test(lastErr))
      if (!transient || attempt === 5) {
        escalateGeminiFailure(endpoint, model, res.status, lastErr)
        throw new Error(`Gemini API 오류 (${endpoint}): ${res.status} ${lastErr}`)
      }
      await new Promise((r) => setTimeout(r, Math.min(2000 * (attempt + 1), 9000)))
    }
    if (!res?.ok) throw new Error(`Gemini API 오류 (${endpoint}): ${lastErr}`)
    const ms = performance.now() - t0
    llmMs += ms
    maxLlmMs = Math.max(maxLlmMs, ms)
    calls++

    const data = (await res.json()) as {
      candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[]
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; cachedContentTokenCount?: number; totalTokenCount?: number }
    }
    const u = data.usageMetadata
    if (u) {
      usage.promptTokens += u.promptTokenCount ?? 0
      usage.candidateTokens += u.candidatesTokenCount ?? 0
      usage.thinkingTokens += u.thoughtsTokenCount ?? 0
      usage.cachedTokens += u.cachedContentTokenCount ?? 0
      lastCallKrw = Number(geminiAiUsageRow({ endpoint, promptTokens: u.promptTokenCount ?? 0, candidateTokens: u.candidatesTokenCount ?? 0, totalTokens: u.totalTokenCount ?? 0, model, cachedTokens: u.cachedContentTokenCount ?? 0 }).costKrw)
      costKrw += lastCallKrw
      try {
        await recordGeminiUsage({ endpoint, promptTokens: u.promptTokenCount ?? 0, candidateTokens: u.candidatesTokenCount ?? 0, totalTokens: u.totalTokenCount ?? 0, userId: opts.userId, model, cachedTokens: u.cachedContentTokenCount ?? 0 })
      } catch (err) {
        console.error("[gemini-usage] 사용량 기록 실패", { endpoint, err })
      }
    }
    return data.candidates?.[0]?.content?.parts ?? []
  }
  const textOf = (parts: GeminiPart[]) => parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim()

  /**
   * 도구를 끄고 한 번 더 — 그때까지 찾은 결과로 답하게 한다. 지시는 마지막 user 턴(도구 결과)에 붙인다.
   * 마무리도 못 하면(시간 · 예산 부족, 호출 실패) 찾은 결과를 그대로 묶는다
   */
  const wrapUp = async (cause: WrapUpCause, budgetOk: boolean): Promise<ToolLoopResult> => {
    // 마무리 호출에 줄 시간이 없으면(null) 모델 없이 묶는다
    const finalizeMs = budgetOk && canFinalizeInTime(clock()) ? finalizeTimeoutMs(clock(), GEMINI_TIMEOUT_MS) : null
    if (finalizeMs !== null) {
      contents[contents.length - 1].parts.push({ text: wrapUpInstruction(cause) })
      try {
        const text = textOf(await callModel(bodyOf("NONE"), finalizeMs))
        if (text) return done(text, { wrappedUp: { cause, by: "model" } })
      } catch (err) {
        console.error("[tool-loop] 마무리 호출 실패 — 찾은 결과를 그대로 돌려준다", { endpoint, cause, err: String(err).slice(0, 300) })
      }
    }
    return done(fallbackAnswer(cause, found), { wrappedUp: { cause, by: "raw" } })
  }

  for (let step = 1; ; step++) {
    const body = bodyOf("AUTO")
    const estimated = estimateGeminiTokens([body]) + 4096

    // 도구 결과가 하나라도 있어야 마무리할 거리가 있다. 첫 호출 전이면 예전처럼 그대로 진행·실패한다
    if (step > 1) {
      const cause = timeCause(clock()) ?? contextCause(estimated, contextTokens)
      if (cause) return wrapUp(cause, await quotaAllows(endpoint, opts.userId, estimated))
      // 이번 호출과 마무리 호출을 둘 다 할 예산이 없으면 지금 마무리한다
      if (!(await quotaAllows(endpoint, opts.userId, estimated * 2))) return wrapUp("budget", await quotaAllows(endpoint, opts.userId, estimated))
      // 사람별 · 회사 예산 — 다음 호출과 마무리 호출 몫이 남지 않으면 지금 마무리한다. 마무리 한 번 몫도 없으면 찾은 결과를 묶는다
      if (opts.budgetLeftKrw) {
        const left = await opts.budgetLeftKrw()
        if (left < lastCallKrw * 2) return wrapUp("budget", left >= lastCallKrw)
      }
    } else {
      await assertGeminiUsageAllowed({ endpoint, userId: opts.userId, estimatedTokens: estimated })
    }

    // 마무리 몫을 빼고 이번 호출에 줄 시간이 없으면(null) 부르지 않고 찾은 결과로 마무리한다
    const timeoutMs = step > 1 ? callTimeoutMs(clock(), GEMINI_TIMEOUT_MS) : GEMINI_TIMEOUT_MS
    if (timeoutMs === null) return wrapUp("time", true)
    let parts: GeminiPart[]
    try {
      parts = await callModel(body, timeoutMs)
    } catch (err) {
      // 마감에 맞추려 줄인 타임아웃에 걸렸으면 찾은 결과로 마무리한다. 다른 오류는 그대로 던진다
      if (step > 1 && opts.deadlineAt !== undefined && err instanceof Error && err.name === "TimeoutError") return wrapUp("time", true)
      throw err
    }
    const callsInTurn = parts.filter((p) => p.functionCall)
    if (callsInTurn.length === 0) return done(textOf(parts))

    // 모델 턴은 받은 그대로(thoughtSignature 포함) 되돌리고, 도구 결과를 한 턴에 모아 보낸다.
    contents.push({ role: "model", parts })
    const responses: GeminiPart[] = []
    let turnMs = 0
    for (const p of callsInTurn) {
      const call = { name: p.functionCall!.name, args: p.functionCall!.args ?? {} }
      const tt = performance.now()
      let result: string
      try {
        result = await runTool(call)
      } catch (err) {
        result = `오류: ${String(err).slice(0, 300)}`
      }
      const ms = Math.round(performance.now() - tt)
      toolMs += ms
      turnMs += ms
      trace.push({ step, tool: call.name, args: call.args, resultChars: result.length, ms })
      found.push({ tool: call.name, args: call.args, excerpt: result.startsWith("오류:") ? "" : result })
      responses.push({ functionResponse: { name: call.name, response: { result: result.slice(0, TOOL_RESULT_MAX_CHARS) } } })
    }
    maxToolTurnMs = Math.max(maxToolTurnMs, turnMs)
    contents.push({ role: "user", parts: responses })
  }
}

/** 일일 한도 안인가 — 한도 오류만 false, 다른 오류(DB 등)는 그대로 던진다 */
async function quotaAllows(endpoint: string, userId: string | undefined, estimatedTokens: number): Promise<boolean> {
  try {
    await assertGeminiUsageAllowed({ endpoint, userId, estimatedTokens })
    return true
  } catch (err) {
    if (err instanceof GeminiQuotaError) return false
    throw err
  }
}

// ─── 지식 카드 자동 갱신 ──────────────────────────────────────────
//
// 업무가 끝나면 그 대화에서 "회사에 계속 남을 사실" 을 뽑아 카드 갱신을 제안한다.
// 두 단으로 나눈 이유는 값이다 — 대부분의 업무에는 남길 지식이 없고, 그 판정은 싼 모델로 충분하다.
// 배경: mydocs/plans/2026-09-10-ai-maintained-cards.md

/** 카드에 담는 것은 "읽는 것" 이다. 행이 쌓이는 자료(연혁·지원사업·재고)는 모델이 따로 맡는다. */
/** 분류 목록은 lib/knowledge-categories.ts 하나에서 온다 — 엄격 모드라 목록 밖은 카드가 되지 않는다 */
const KNOWLEDGE_SCOPE = `카드에 담는 것은 **회사에 계속 남는 서술**이고, 아래 분류 중 하나에 들어가야 한다.
어느 분류에도 맞지 않으면 카드로 만들지 않는다 (「기타」는 없다):
${KNOWLEDGE_CATEGORIES.map((c) => `- ${c.name}: ${c.scope}`).join("\n")}

어느 분류든 "어떤 방식을 왜 그렇게 정했는지 (배경과 근거)" 는 함께 담는다.

담지 않는 것:
- 이 업무에서만 쓰는 일정·담당·진행 상황 (업무 카드가 맡는다)
- 날짜와 건수가 쌓이는 목록 — 연혁·지원사업·수상·학회·재고·견적·상표/특허 (각자 다른 표가 맡는다)
- 한 번 쓰고 마는 잡담, 인사, 확인 메시지

**절대 담지 않는 것 — 비밀정보.**
계정 ID·비밀번호·인증번호·API 키·카드번호·계좌번호·주민등록번호·개인 연락처는
대화에 적혀 있더라도 카드에 옮기지 않는다. "계정 정보는 담당자에게 문의" 처럼 가리키는 문장만 쓴다.
(사내 채팅에 평문 비밀번호가 실린 사례가 있다 — mydocs/orders/20260907.md)`

export interface KnowledgeTopic {
  /** 카드 제목이 될 주제 */
  title: string
  /** 무엇이 확정됐나 (한두 문장) */
  summary: string
  /** KNOWLEDGE_CATEGORIES 의 이름. 목록 밖이면 detectKnowledge 가 버린다 */
  category: string
}

/**
 * 1단 — 이 대화에 카드로 남길 지식이 있나. 없으면 빈 배열.
 * 싼 모델로 돌린다. 대부분 여기서 끝난다.
 */
export async function detectKnowledge(
  taskName: string,
  messages: { author: string; content: string }[],
  userId?: string
): Promise<KnowledgeTopic[]> {
  if (messages.length === 0) return []
  const text = messages.map((m) => `${m.author}: ${m.content}`).join("\n").slice(0, 20_000)

  const prompt = `아래는 방금 완료된 업무의 대화 기록입니다.
이 대화에서 **회사 지식 카드에 남길 만한 것**이 있는지 판단하세요.

${KNOWLEDGE_SCOPE}

## 업무명
${taskName}

## 대화
${text}

남길 것이 없으면 빈 배열을 반환하세요. 대부분의 업무에는 없습니다 — 없는데 억지로 만들지 마세요.
있으면 주제마다 분류, 카드 제목, 확정된 내용을 적으세요. 최대 2개.
분류는 위 목록의 이름 그대로 씁니다. 목록에 맞는 분류가 없는 주제는 빼세요.

반드시 JSON만: {"topics": [{"category": "분류 이름", "title": "카드 제목", "summary": "무엇이 확정됐나"}]}`

  try {
    const raw = await callGemini(prompt, "cardDetect", userId, 0, { model: LITE_MODEL })
    const m = raw.match(/\{[\s\S]*\}/)
    if (!m) return []
    const parsed = JSON.parse(m[0]) as { topics?: (Omit<KnowledgeTopic, "category"> & { category?: unknown })[] }
    return (parsed.topics ?? [])
      .map((t) => ({ title: t?.title, summary: t?.summary, category: matchCategory(t?.category) }))
      .filter((t): t is KnowledgeTopic => Boolean(t.title && t.summary && t.category))
      .slice(0, 2)
  } catch (err) {
    console.error("[ai/detectKnowledge] 판정 실패", { taskName, err })
    return []
  }
}

export interface CardDraft {
  title: string
  /** CardContent 의 sections (text 만 쓴다) */
  sections: { type: "text"; title: string; body: string }[]
  /** 왜 이렇게 바꾸는지 한 줄 */
  reason: string
  /** 지금 카드와 같은 주제인가. 기존 카드가 없으면 undefined. false 면 호출부가 새 카드로 다시 만든다 */
  sameTopic?: boolean
  /** 근거 대화에서 글자 그대로 옮긴 구절(옴니스 코어 P7) — 서버가 원문에서 찾아 근거(Evidence)로 남긴다 */
  quotes?: string[]
}

/**
 * 2단 — 카드 본문을 통째로 다시 쓴다 (증분이 아니다. rebuildTask 와 같은 방식).
 * 기존 카드가 있으면 그 본문을 주고 고쳐 쓰게 하고, 없으면 새로 만든다.
 *
 * 사람이 고친 섹션은 건드리지 않게 프롬프트로 막는다 — 저자 구분은 OmnisCardVersion.authorKind 가 맡는다.
 */
export async function draftCardUpdate(
  topic: KnowledgeTopic,
  existing: { title: string; body: string; humanEdited: boolean; evidenceUntil?: string | null } | null,
  evidence: string,
  userId?: string,
  /** 이번 근거의 가장 늦은 날짜 */
  evidenceAt?: string | null
): Promise<CardDraft | null> {
  // 날짜로 판단한다 — 옛 근거가 나중에 처리돼도 최신 결론을 덮지 않게.
  // 실측(2026-10-02): 「Neurogel 로 변경」(2025-10) 업무가 늦게 처리되며 「애드힐 확정」(2026-08) 카드를 덮었다.
  const older = !!(existing?.evidenceUntil && evidenceAt && evidenceAt < existing.evidenceUntil)
  const existingBlock = existing
    ? `## 지금 카드 (${existing.evidenceUntil ? `${existing.evidenceUntil} 까지의 자료로 쓴 것` : "근거 날짜 모름"})
제목: ${existing.title}
${existing.body}
${existing.humanEdited ? "\n**이 카드는 사람이 직접 고친 적이 있다. 기존 문장을 지우지 말고, 새로 확정된 것만 보태거나 그 부분만 고쳐라.**" : ""}

먼저 판단하세요: 이번 주제가 지금 카드와 **같은 주제**인가? 같은 제품·같은 규칙·같은 절차를 다루면 같은 주제다.
비슷한 말이 나와도 대상이 다르면(예: 로고 규칙 카드에 메일 표기 규칙) 다른 주제다. 다른 주제면 sameTopic 을 false 로 두고 나머지는 비워도 된다.

같은 주제면:
- 이번 주제와 관계없는 기존 섹션은 글자 그대로 둔다. 지우지 않는다.
${older
  ? `- **이번 근거(${evidenceAt} 까지)는 지금 카드보다 오래됐다.** 지금 카드와 부딪히는 내용은 지금 카드를 따른다. 부딪히지 않는 새 사실만 보탠다.`
  : `- 이번 근거${evidenceAt ? `(${evidenceAt} 까지)` : ""}가 지금 카드보다 새롭다. 부딪히면 이번 근거를 따르고, 바뀐 것은 「바뀐 결정」 섹션에 "이전: … → 지금: …" 한 줄로 남긴다.`}`
    : "## 지금 카드\n(없다. 새로 만든다)"

  const prompt = `당신은 HADD Science 사내 지식 카드를 관리합니다.
아래 근거를 바탕으로 카드 본문을 **통째로 다시** 써 주세요.

${KNOWLEDGE_SCOPE}

${existingBlock}

## 이번에 확정된 것
${topic.title} — ${topic.summary}

## 근거 (실제 대화)
${evidence.slice(0, 12_000)}

규칙:
- 근거에 있는 내용만 쓰세요. 짐작해서 채우지 마세요.
- 날짜·담당자·진행 상황은 넣지 마세요. 지금도 내년에도 맞는 문장만 남깁니다.
- 섹션은 2~4개, 각 섹션은 문단이나 짧은 목록으로. 표는 쓰지 마세요.
- 한국어로, 회사 안에서 읽을 문장으로 씁니다.

- 근거 안에서도 같은 사안에 말이 바뀌었으면 날짜가 늦은 말이 최종이다.
- quotes 에는 카드 내용의 근거가 된 대화 구절을 **글자 그대로** 1~3개 옮긴다(각 80자 이내, 날짜 · 이름 머리는 빼고 본문만).

반드시 JSON만:
{${existing ? '"sameTopic": true|false, ' : ""}"title": "카드 제목", "sections": [{"type":"text","title":"섹션 제목","body":"본문"}], "reason": "무엇을 왜 바꿨는지 한 줄", "quotes": ["대화 구절 그대로"]}`

  try {
    const raw = await callGemini(prompt, "cardDraft", userId, 0.2, {
      model: process.env.OMNIS_CARD_MODEL ?? "gemini-3.8-flash",
    })
    const m = raw.match(/\{[\s\S]*\}/)
    if (!m) return null
    const parsed = JSON.parse(m[0]) as CardDraft
    if (existing && parsed?.sameTopic === false) return { title: "", reason: "", sections: [], sameTopic: false }
    if (!parsed?.title || !Array.isArray(parsed.sections) || parsed.sections.length === 0) return null
    return {
      sameTopic: existing ? true : undefined,
      title: parsed.title,
      reason: parsed.reason ?? "",
      sections: parsed.sections
        .filter((x) => x?.body?.trim())
        .map((x) => ({ type: "text" as const, title: x.title ?? "", body: x.body })),
      quotes: Array.isArray(parsed.quotes) ? parsed.quotes.filter((q): q is string => typeof q === "string" && !!q.trim()).slice(0, 3) : [],
    }
  } catch (err) {
    console.error("[ai/draftCardUpdate] 초안 실패", { topic: topic.title, err })
    return null
  }
}
