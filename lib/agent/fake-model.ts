// 시험용 모델 — 벤더를 부르지 않고 질문을 되받아 답한다. e2e 가 @옴니스 → 세션 → 답 → 방 안내까지를
// 실제 Workflow · 저장 경로로 돌리게 한다(tests/feature/omnis-mention-session.spec.ts).
// OMNIS_AGENT_FAKE=1 일 때만, 운영 배포(VERCEL_ENV=production)에서는 켜지지 않는다 — lib/agent/model.ts realModel
import type { LanguageModel } from "ai"

type V4 = Extract<Exclude<LanguageModel, string>, { specificationVersion: "v4" }>
type CallOptions = Parameters<V4["doStream"]>[0]
type StreamPart = Awaited<ReturnType<V4["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never

export function fakeAgentEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.OMNIS_AGENT_FAKE === "1" && env.VERCEL_ENV !== "production"
}

/** 마지막 사용자 글의 글자만 */
export function lastUserText(prompt: CallOptions["prompt"]): string {
  const last = [...prompt].reverse().find((m) => m.role === "user")
  if (!last || !Array.isArray(last.content)) return ""
  return last.content.map((p) => (p.type === "text" ? p.text : "")).join(" ").trim()
}

export function fakeAnswer(question: string): string {
  const q = question.replace(/\s+/g, " ").slice(0, 40)
  // 세 줄 — 방 안내는 앞 두 줄만 싣는다(lib/omnis-mention-rules.ts answerSummary). 셋째 줄은 세션에만 있어야 한다
  return `시험 답입니다 — 「${q}」 를 받았어요.\n실제 모델은 부르지 않았습니다.\n셋째 줄은 세션에만 있습니다.`
}

/**
 * 시험 도구 부르기 — 마지막 사용자 글에 `[[도구 이름 {"입력":"json"}]]` 이 있으면, 그 글에 처음 답할 때 그 도구를 부른다.
 * 도구 결과 · 확인 카드 응답 뒤(마지막 글이 사용자 글이 아니면)에는 보통 답을 한다. e2e 가 실제 도구 목록 · 확인 카드 · 실행 경로를 지나게 한다.
 */
export function scriptedToolCall(prompt: CallOptions["prompt"]): { toolName: string; input: string } | null {
  const last = prompt[prompt.length - 1]
  if (!last || last.role !== "user") return null
  const m = /\[\[([a-z_]+)\s+(\{[\s\S]*?\})\]\]/.exec(lastUserText(prompt))
  if (!m) return null
  try {
    JSON.parse(m[2])
  } catch {
    return null
  }
  return { toolName: m[1], input: m[2] }
}

/** 시험 답 늦추기 — 글에 `[[wait 3000]]` 이 있으면 그만큼(최대 15초) 있다가 답한다. 「답하는 중」 을 e2e 가 만든다 */
export function scriptedWait(text: string): number {
  const ms = [...text.matchAll(/\[\[wait (\d+)\]\]/g)].map((m) => Number(m[1]))
  return Math.min(15_000, Math.max(0, ...ms))
}

/** 시험 오류 — 글에 `[[fail]]` 이 있으면 모델이 오류를 낸다 */
export const scriptedFail = (text: string) => text.includes("[[fail]]")

/** 시험 사용량 — 글에 `[[out 1000000]]` 이 있으면 그만큼 출력 토큰을 쓴 것으로 친다(예산 상한을 e2e 가 만든다) */
export function scriptedOutput(text: string): number {
  return Number(/\[\[out (\d+)\]\]/.exec(text)?.[1] ?? 0)
}

function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (!ms || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => { clearTimeout(t); resolve() }, { once: true })
  })
}

const usage = (out = 0) => ({
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: out, text: out, reasoning: 0 },
})
const STOP = { unified: "stop" as const, raw: "stop" }

export function fakeAgentModel(spec: { vendor: string; model: string }): V4 {
  return {
    specificationVersion: "v4",
    provider: spec.vendor,
    modelId: spec.model,
    supportedUrls: {},
    async doGenerate(options: CallOptions) {
      return { content: [{ type: "text", text: fakeAnswer(lastUserText(options.prompt)) }], finishReason: STOP, usage: usage(), warnings: [] }
    },
    async doStream(options: CallOptions) {
      const asked = lastUserText(options.prompt)
      await waitFor(scriptedWait(asked), options.abortSignal)
      if (scriptedFail(asked)) throw new Error("시험 오류")
      const out = scriptedOutput(asked)
      const call = scriptedToolCall(options.prompt)
      if (call) {
        const parts: StreamPart[] = [
          { type: "stream-start", warnings: [] },
          { type: "tool-call", toolCallId: `fake-${Date.now()}`, toolName: call.toolName, input: call.input },
          { type: "finish", usage: usage(out), finishReason: { unified: "tool-calls", raw: "tool_calls" } },
        ]
        return {
          stream: new ReadableStream<StreamPart>({
            start(c) {
              for (const p of parts) c.enqueue(p)
              c.close()
            },
          }),
        }
      }
      const text = fakeAnswer(lastUserText(options.prompt))
      const parts: StreamPart[] = [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: text },
        { type: "text-end", id: "t" },
        { type: "finish", usage: usage(out), finishReason: STOP },
      ]
      return {
        stream: new ReadableStream<StreamPart>({
          start(c) {
            for (const p of parts) c.enqueue(p)
            c.close()
          },
        }),
      }
    },
  } as V4
}
