// 에이전트 실행의 DB 쪽 — Workflow 단계(lib/agent/steps.ts)와 API(lib/agent/service.ts)가 부른다.
//
// 실행 상태(대화 · 쓰기 제안 · 사용량)는 전부 DB 에 남긴다. Workflow 는 한 번 돌고 끝나는 「한 구간」 이고,
// 확인을 기다리는 동안에는 아무것도 돌지 않는다 — 사람이 [확인] 을 누르면 DB 의 대화에 승인 응답을 붙여 새 구간을 연다.
import type { ModelMessage } from "ai"
import { prisma } from "@/lib/db"
import { checkBudgetAlertsSoon } from "@/lib/ai-budget-alerts"
import type { Prisma } from "@/generated/prisma/client"
import { writeActivity } from "@/lib/api"
import { finishRun, runQuestionText } from "./open-run"
import { getSystemUserId } from "@/lib/system-user"
import { modelFor, modelKey, type AgentLimits, type ModelChoice } from "@/lib/ai-models"
import { agentLimitsFor } from "./budget-limits"
import { recordAgentBigRun } from "./big-run"
import { costOf } from "@/lib/ai-pricing"
import type { AskSource } from "@/lib/omnis-ask"
import { agentInstructions } from "./prompt"
import { isIntern } from "@/lib/access/principal"
import { internAgentToolAllowed } from "@/lib/access/intern-policy"
import { agentToolSpecs, buildPreview, callerFor, executeWrite, isWriteTool, runReadTool, type AgentToolSpec, type AgentWriteTool, type WritePreview } from "./tools"
import { executeOutput, isOutputTool } from "./outputs"
import { checkExecution, planHash, type StepStatus } from "./approval"
import { redactSecrets, secretBlockReason } from "./secrets"
import { limitMessage, limitReason, type Spent, type StepUsage } from "./limits"
import { approvalResponses, pendingApprovals } from "./messages"
import {
  alreadyNudged, calledWriteTool, FORWARD_TOOLS, forwardedNumbers, forwardPromise, forwardPromiseNudge, missingNumbersLine,
  NOTHING_FORWARDED_NOTE, NOTHING_WRITTEN_NOTE, writePromise, writePromiseNudge,
} from "./chat-approval"
import { RUN_STOPPED_RESULT } from "./stop-stream"
import { dispatchAgentPushSafe } from "@/lib/chat-push"
import { noticeRunEnd } from "@/lib/omnis-mention-notice"
import { seoulDayLabel } from "@/lib/calendar/time"
import { READ_ONLY_BLOCK_REASON, modeInstructions, parseAgentPermissionMode, routeWrites, toolsForMode } from "./permission-mode"


/** 실행이 끝났다 — 사람 방 안내(@옴니스) + 큰 실행이면 기록(lib/agent/big-run.ts) */
async function endRun(run: { id: string; roomId: string; userId: string }, status: "DONE" | "LIMIT" | "FAILED" | "STOPPED", answer?: string) {
  await noticeRunEnd(run, status, answer)
  await recordAgentBigRun(run.id, status)
}

export interface AgentContext {
  ok: true
  messages: ModelMessage[]
  instructions: string
  model: ModelChoice
  modelKey: string
  providerOptions: Record<string, Record<string, string | boolean | string[]>>
  tools: AgentToolSpec[]
  limits: AgentLimits
  spent: Spent
}

export function providerOptionsFor(m: ModelChoice): AgentContext["providerOptions"] {
  if (m.vendor === "openai") {
    // store=false — 대화를 OpenAI 쪽에 남기지 않는다. 그 대신 추론 항목을 다음 요청에 되돌리려면 암호화된 추론 내용을 받아 둔다
    return { openai: { store: false, include: ["reasoning.encrypted_content"], ...(m.reasoning ? { reasoningEffort: m.reasoning } : {}) } }
  }
  if (m.vendor === "anthropic" && m.reasoning) return { anthropic: { effort: m.reasoning } }
  return {}
}

/** 서울 날짜와 요일 — 「다음 주」「이번 달」 을 모델이 날짜로 풀려면 요일이 필요하다(list_calendar) */
const kstToday = () => seoulDayLabel(new Date())

export async function loadContext(runId: string): Promise<AgentContext | { ok: false; reason: string }> {
  const run = await prisma.agentRun.findUnique({ where: { id: runId } })
  if (!run) return { ok: false, reason: "실행이 없습니다" }
  if (run.status !== "RUNNING") return { ok: false, reason: `실행 상태가 ${run.status} 입니다` }
  const user = await prisma.user.findUnique({ where: { id: run.userId }, select: { name: true, agentPermissionMode: true } })
  // 권한 모드(lib/agent/permission-mode.ts) — 구간마다 DB 에서 읽는다. 읽기만이면 쓰기 도구를 주지 않는다
  const mode = parseAgentPermissionMode(user?.agentPermissionMode)
  const [vendor, ...rest] = run.model.split(":")
  const base = modelFor("agent")
  const model: ModelChoice = { vendor: vendor as ModelChoice["vendor"], model: rest.join(":"), reasoning: base.reasoning }
  const limits = await agentLimitsFor(run.userId, Number(run.costKrw))
  return {
    ok: true,
    messages: run.messages as unknown as ModelMessage[],
    instructions: [agentInstructions({ today: kstToday(), userName: user?.name ?? "직원" }), modeInstructions(mode)]
      .filter(Boolean)
      .join("\n\n"),
    model,
    modelKey: modelKey(model),
    providerOptions: providerOptionsFor(model),
    tools: toolsForMode(await agentToolSpecs({ userId: run.userId }), mode),
    limits,
    spent: { turns: run.turns, krw: Number(run.costKrw) },
  }
}

// ─── 도구 실행 ───────────────────────────────────────────────────────

export async function readTool(runId: string, name: string, input: Record<string, unknown>): Promise<string> {
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, select: { userId: true, roomId: true, sources: true, status: true } })
  // 사용자가 멈췄다 — 도구를 돌리지 않고, Workflow 의 stopWhen 이 이 값을 보고 모델을 더 부르지 않는다
  if (run.status === "STOPPED") return RUN_STOPPED_RESULT
  const caller = await callerFor(run.userId)
  // 메일 — 나 혼자 있는 옴니스 방에서만, 연결 카드 · 초안 카드를 남긴다(보내기는 사람이 카드에서)
  const { isMailTool } = await import("@/lib/tools/defs-mail")
  if (isMailTool(name) && !caller.intern) {
    const { runAgentMailTool } = await import("./mail-tools")
    return runAgentMailTool({ id: runId, roomId: run.roomId }, name, input, caller)
  }
  const before = (run.sources as unknown as AskSource[]) ?? []
  const r = await runReadTool(name, input, caller, before, { roomId: run.roomId })
  if (r.sources.length !== before.length) {
    await prisma.agentRun.update({ where: { id: runId }, data: { sources: r.sources as unknown as Prisma.InputJsonValue } })
  }
  return r.text
}

/**
 * 확인 없이 바로 도는 일 하나 — 작업용 컴퓨터(lib/workbench/agent-tools.ts). 카드를 만들지 않는다(2026-12-14).
 * 켜진 사람 · 인턴 · 읽기만 모드는 실행 때 다시 본다(모델에게 준 목록이 바뀌었어도).
 */
export async function runTool(runId: string, name: string, input: Record<string, unknown>): Promise<string> {
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, select: { userId: true, roomId: true, status: true } })
  if (run.status === "STOPPED") return RUN_STOPPED_RESULT
  const { isWorkbenchTool, executeWorkbench } = await import("@/lib/workbench/agent-tools")
  const { workbenchEnabledFor } = await import("@/lib/workbench/config")
  if (!isWorkbenchTool(name) || !workbenchEnabledFor(run.userId)) return `실행하지 않았습니다: 열려 있지 않은 도구입니다 (${name})`
  if (!internAgentToolAllowed(name) && (await isIntern(run.userId))) return `실행하지 않았습니다: 열려 있지 않은 도구입니다 (${name})`
  const user = await prisma.user.findUnique({ where: { id: run.userId }, select: { agentPermissionMode: true } })
  if (parseAgentPermissionMode(user?.agentPermissionMode) === "READ_ONLY") return `실행하지 않았습니다: ${READ_ONLY_BLOCK_REASON}`
  try {
    const r = await executeWorkbench(name, input, { userId: run.userId, roomId: run.roomId, runId })
    return r.ok ? r.text : `실행하지 못했습니다: ${r.text}`
  } catch (err) {
    // 던지지 않는다 — 던지면 Workflow 가 단계를 다시 돌린다(시작은 같은 실행 · 같은 요청이면 새 작업을 만들지 않는다)
    return `실행하지 못했습니다: ${err instanceof Error ? err.message : String(err)}`
  }
}

/**
 * 확인된 쓰기 하나. 카드가 APPROVED 이고 도구 · 입력이 같아야 돈다(checkExecution).
 * APPROVED → EXECUTED 를 조건부로 한 번에 바꿔 같은 승인이 두 번 쓰이지 않게 한다.
 */
export async function writeTool(runId: string, name: string, input: Record<string, unknown>, toolCallId: string): Promise<string> {
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId }, select: { userId: true, roomId: true, status: true } })
  if (run.status === "STOPPED") return RUN_STOPPED_RESULT
  const step = await prisma.agentStep.findUnique({ where: { runId_toolCallId: { runId, toolCallId } } })
  const check = checkExecution(step ? { ...step, status: step.status as StepStatus } : null, { toolName: name, input })
  if (!check.ok) return `실행하지 않았습니다: ${check.error}`
  if (!isWriteTool(name) && !isOutputTool(name)) return `실행하지 않았습니다: 열려 있지 않은 쓰기 도구입니다 (${name})`
  if (!internAgentToolAllowed(name) && (await isIntern(run.userId))) return `실행하지 않았습니다: 열려 있지 않은 쓰기 도구입니다 (${name})`

  const claimed = await prisma.agentStep.updateMany({
    where: { id: step!.id, status: "APPROVED" },
    data: { status: "EXECUTED", executedAt: new Date() },
  })
  if (claimed.count !== 1) return "실행하지 않았습니다: 이미 실행한 제안입니다 — 같은 승인은 한 번만 씁니다"

  try {
    // 결과물(문서 초안 · 파일 · 기록 제안)은 이 방에 붙는다 — 방 · 사람을 넘긴다
    const r = isOutputTool(name)
      ? await executeOutput(name, input, { runId, roomId: run.roomId, userId: run.userId, env: step!.clientEnv })
      : await executeWrite(name as AgentWriteTool, input, await callerFor(run.userId))
    await prisma.agentStep.update({ where: { id: step!.id }, data: { status: r.ok ? "EXECUTED" : "FAILED", result: r.text.slice(0, 4000) } })
    // 결과물은 결과 글이 초안 본문 그대로라 모델이 「확인을 기다린다」 고 다시 쓰는 일이 있었다(2026-10-30 주간보고 실측) — 실행됐다는 것을 앞에 박는다
    const done = isOutputTool(name) || name === "write_weekly_report" ? `사용자가 확인해 실행을 마쳤습니다. 다시 확인을 요청하지 마세요.\n${r.text}` : r.text
    return r.ok ? done : `실행이 실패했습니다: ${r.text}`
  } catch (err) {
    // 던지지 않는다 — 던지면 Workflow 가 단계를 다시 돌리고, 두 번째는 위의 조건부 갱신에서 막혀 사람이 보기에 이유가 흐려진다
    const msg = err instanceof Error ? err.message : String(err)
    await prisma.agentStep.update({ where: { id: step!.id }, data: { status: "FAILED", result: msg.slice(0, 4000) } })
    return `실행이 실패했습니다: ${msg}`
  }
}

// ─── 구간 끝 ─────────────────────────────────────────────────────────

export interface PassStep extends StepUsage {
  finishReason: string
  text: string
}

export interface PassResult {
  messages: ModelMessage[]
  steps: PassStep[]
  error?: string
  /** Workflow 의 마지막 구간 — 여기서 autoContinue 를 돌려주면 이어 갈 구간이 없다 */
  lastPass?: boolean
}

async function postOmnisMessage(roomId: string, content: string, omnisQueryId?: string) {
  const systemId = await getSystemUserId()
  const now = new Date()
  const [message] = await prisma.$transaction([
    prisma.chatMessage.create({ data: { roomId, authorId: systemId, content, createdAt: now, ...(omnisQueryId ? { omnisQueryId } : {}) }, select: { id: true } }),
    prisma.chatRoom.update({ where: { id: roomId }, data: { lastMessageAt: now } }),
  ])
  return message.id
}

/**
 * 사용자가 멈춘 실행의 구간 끝. 사용량은 이미 남겼다(savePass 앞부분). 확인 카드는 만들지 않고, 기다리던 카드도 버린다.
 * 그때까지 흘러나온 답이 있으면 옴니스 글로 남기고 그 글을 실행에 적는다 — 화면이 「중지됨」 을 붙인다.
 * 상태는 STOPPED 그대로 둔다. 기기 알림은 보내지 않는다 — 멈춘 사람이 화면을 보고 있다
 */
async function saveStopped(
  run: { id: string; roomId: string; userId: string; questionMessageId: string; sources: unknown },
  base: { messages: Prisma.InputJsonValue; turns: number; costKrw: number },
  lastText: string,
): Promise<{ autoContinue: false; status: "STOPPED" }> {
  await prisma.agentStep.updateMany({ where: { runId: run.id, status: { in: ["PENDING", "APPROVED"] } }, data: { status: "EXPIRED" } })
  let stoppedMessageId: string | null = null
  if (lastText) {
    const question = await runQuestionText(run)
    const sources = (run.sources as AskSource[]) ?? []
    const saved = await prisma.omnisQuery.create({
      data: { userId: run.userId, question, answer: lastText, sources: sources as unknown as Prisma.InputJsonValue },
    })
    stoppedMessageId = await postOmnisMessage(run.roomId, lastText, saved.id)
  }
  await prisma.agentRun.update({ where: { id: run.id }, data: { ...base, stoppedMessageId } })
  await endRun(run, "STOPPED")
  return { autoContinue: false, status: "STOPPED" }
}

/** 상태를 RUNNING 에서만 바꾼다. 그사이 사용자가 멈췄으면(STOPPED) false */
async function moveFromRunning(run: { id: string; roomId: string; userId: string }, data: Prisma.AgentRunUpdateManyMutationInput): Promise<boolean> {
  return (await finishRun(run, String(data.status ?? "RUNNING"), (tx) => tx.agentRun.updateMany({ where: { id: run.id, status: "RUNNING" }, data }))) === 1
}

/**
 * 한 구간이 끝났다 — 사용량을 남기고, 승인 요청이 있으면 카드를 만들고, 아니면 답을 방에 남긴다.
 * 돌려주는 autoContinue=true 면 이번 제안이 전부 막혀(비밀 · 대상 없음) 사람이 누를 것이 없다 —
 * Workflow 가 거절 응답을 붙인 대화로 곧바로 한 구간 더 돈다(모델이 이유를 사람에게 설명한다).
 */
export async function savePass(runId: string, pass: PassResult): Promise<{ autoContinue: boolean; status: string }> {
  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } })
  const [vendor, ...rest] = run.model.split(":")
  const mKey = run.model
  const now = new Date()

  // 멈춘 실행에서 벤더를 부르지 않고 끝낸 호출(토큰 0)은 남기지 않는다
  const used = pass.steps.filter((s) => s.inputTokens + s.outputTokens > 0)
  if (used.length > 0) {
    await prisma.aiUsage.createMany({
      data: used.map((s) => {
        const c = costOf(mKey, s)
        return {
          vendor, model: rest.join(":"), feature: "agent",
          inputTokens: s.inputTokens, cachedInputTokens: s.cachedInputTokens, outputTokens: s.outputTokens, reasoningTokens: s.reasoningTokens,
          costUsd: c.usd, costKrw: c.krw, userId: run.userId, roomId: run.roomId, runId, createdAt: now,
        }
      }),
    })
    // 월 상한 80% · 100% 알림 — 1분에 한 번만 본다(lib/ai-budget-alerts)
    await checkBudgetAlertsSoon()
  }
  const spent: Spent = {
    turns: run.turns + pass.steps.length,
    krw: Number(run.costKrw) + pass.steps.reduce((a, s) => a + costOf(mKey, s).krw, 0),
  }
  // instructions 는 매 구간 새로 넣는다 — 대화에 남은 system 은 빼고 저장한다
  const messages = pass.messages.filter((m) => m.role !== "system")
  const lastText = pass.steps.at(-1)?.text.trim() ?? ""

  const base = { messages: messages as unknown as Prisma.InputJsonValue, turns: spent.turns, costKrw: spent.krw }

  // 사용자가 멈췄다(중지 API 가 RUNNING → STOPPED). 오류로 끝났어도 같다 — 멈춘 것이 먼저다
  if (run.status === "STOPPED") return saveStopped(run, base, lastText)

  if (pass.error) {
    const error = pass.error.slice(0, 2000)
    await finishRun(run, "FAILED", (tx) => tx.agentRun.updateMany({ where: { id: runId }, data: { ...base, status: "FAILED", error } }))
    await endRun(run, "FAILED")
    return { autoContinue: false, status: "FAILED" }
  }

  const approvals = pendingApprovals(messages)
  const known = new Set((await prisma.agentStep.findMany({ where: { runId }, select: { toolCallId: true } })).map((s) => s.toolCallId))
  const fresh = approvals.filter((a) => !known.has(a.toolCallId))

  if (fresh.length > 0) {
    // 권한 모드 — 바로 실행(카드를 승인해 둔다) · 확인 카드 · 막음. 모드는 지금 DB 의 값이다(화면 값을 믿지 않는다)
    const previews: WritePreview[] = []
    for (const a of fresh) {
      previews.push(await buildPreview(a.toolName, a.input, { userId: run.userId, roomId: run.roomId }).catch((e): WritePreview => ({
        title: a.toolName, target: "", changes: [], risk: "", problem: `카드를 만들지 못했습니다: ${e instanceof Error ? e.message : e}`,
      })))
    }
    const owner = await prisma.user.findUnique({ where: { id: run.userId }, select: { agentPermissionMode: true } })
    const routes = routeWrites(parseAgentPermissionMode(owner?.agentPermissionMode), fresh)
    const drafts = []
    for (const [i, a] of fresh.entries()) {
      const route = routes[i]
      const preview = previews[i]
      const secret = secretBlockReason(a.input)
      const blockedReason = secret ?? (preview.problem ? `${preview.problem} — 실행해도 실패합니다` : null) ?? (route.kind === "block" ? route.reason : null)
      // 막힌 카드에는 값을 가려 남긴다 — 비밀을 카드 표에 옮겨 적지 않는다
      if (secret) {
        preview.target = redactSecrets(preview.target)
        preview.changes = preview.changes.map((c) => ({ ...c, before: c.before === null ? null : redactSecrets(c.before), after: redactSecrets(c.after) }))
      }
      const status: StepStatus = blockedReason ? "BLOCKED" : route.kind === "run" ? "APPROVED" : "PENDING"
      drafts.push({
        runId, toolCallId: a.toolCallId, approvalId: a.approvalId, toolName: a.toolName,
        input: a.input as Prisma.InputJsonValue, preview: preview as unknown as Prisma.InputJsonValue,
        planHash: planHash({ runId, toolCallId: a.toolCallId, toolName: a.toolName, input: a.input, preview }),
        status, blockedReason,
        // 자동 승인은 서버가 카드를 승인해 둔다(decidedById 없이 decidedAt 만) — 실행은 늘 그렇듯 checkExecution 을 지나고 카드가 기록으로 남는다
        decidedAt: status === "APPROVED" ? now : null,
      })
    }
    // 상태를 먼저 잡고 카드를 만든다 — 그사이 사용자가 멈췄으면(STOPPED) 카드를 만들지 않는다
    // 사람이 누를 카드(PENDING)가 없으면(막힘 · 자동 승인뿐) 응답을 붙여 바로 이어 간다
    const noPending = drafts.every((d) => d.status !== "PENDING")
    const nextMessages = [...messages, approvalResponses(drafts)]
    // 누를 것 없이 이어 갈 때 — 다만 상한에 닿았으면 멈춘다
    const reason = noPending ? limitReason(spent, await agentLimitsFor(run.userId, spent.krw)) : null
    const target = !noPending ? "AWAITING_APPROVAL" : reason ? "LIMIT" : "RUNNING"
    const claimed = await moveFromRunning(
      run,
      noPending ? { ...base, messages: nextMessages as unknown as Prisma.InputJsonValue, status: target } : { ...base, status: target },
    )
    if (!claimed) return saveStopped(run, base, lastText)
    // 상한에 닿아 이어 가지 않으면 자동 승인해 둔 카드는 실행되지 않는다 — 「실행 중」 으로 남기지 않는다
    for (const d of drafts) await prisma.agentStep.create({ data: target === "LIMIT" && d.status === "APPROVED" ? { ...d, status: "EXPIRED" as const } : d })
    if (lastText) await postOmnisMessage(run.roomId, lastText)
    if (target === "LIMIT") {
      await postOmnisMessage(run.roomId, limitMessage(reason!, spent))
      await dispatchAgentPushSafe({ roomId: run.roomId, userId: run.userId, kind: "limit", text: limitMessage(reason!, spent) })
      await endRun(run, "LIMIT")
      return { autoContinue: false, status: "LIMIT" }
    }
    if (target === "RUNNING") return { autoContinue: true, status: "RUNNING" }
    // 확인 카드가 떴다 — 사람이 눌러야 이어 간다. 그 방을 보고 있지 않으면 기기로 알린다(보고 있으면 service worker 가 거른다)
    await dispatchAgentPushSafe({ roomId: run.roomId, userId: run.userId, kind: "approval" })
    // 방에서 부른 세션이면 그 방에도 — 요청자만 누를 수 있다는 것을 다른 참여자도 안다
    await noticeRunEnd(run, "AWAITING_APPROVAL")
    return { autoContinue: false, status: "AWAITING_APPROVAL" }
  }

  // 모델이 도구를 더 부르려던 참에 stopWhen(상한)에 걸려 멈췄다
  const last = pass.steps.at(-1)
  const reason = limitReason(spent, await agentLimitsFor(run.userId, spent.krw))
  if (last?.finishReason === "tool-calls" && reason) {
    await finishRun(run, "LIMIT", (tx) => tx.agentRun.updateMany({ where: { id: runId }, data: { ...base, status: "LIMIT" } }))
    await postOmnisMessage(run.roomId, [lastText, limitMessage(reason, spent)].filter(Boolean).join("\n\n"))
    await dispatchAgentPushSafe({ roomId: run.roomId, userId: run.userId, kind: "limit", text: lastText || limitMessage(reason, spent) })
    await endRun(run, "LIMIT")
    return { autoContinue: false, status: "LIMIT" }
  }

  // 「적겠습니다」 라고 하면서 이 실행에서 쓰기 도구를 하나도 부르지 않았다(2026-11-10 김아리 1:1) — 판정은 lib/agent/chat-approval.ts.
  // 한 번 더 돌려 도구를 부르게 하고(부르면 확인 카드), 그래도 쓰지 않았으면 답 끝에 사실 한 줄을 붙인다
  // 「개발자에게 전달하겠습니다」 라고 하면서 request_feature · send_feedback 을 부르지 않았다(2026-12-10 노혜린 요청 8f15fec6) — 같은 방식으로 잡는다
  let note = ""
  const forward = forwardPromise(lastText)
  const forwardMissed = forward !== null && !calledWriteTool(messages, (n) => FORWARD_TOOLS.includes(n))
  const promise = forwardMissed ? null : writePromise(lastText)
  const writeMissed = promise !== null && !calledWriteTool(messages, (n) => isWriteTool(n) || isOutputTool(n))
  if (forwardMissed || writeMissed) {
    if (!alreadyNudged(messages) && !pass.lastPass && !reason) {
      const nudge = forwardMissed ? forwardPromiseNudge(forward) : writePromiseNudge(promise!)
      if (!(await moveFromRunning(run, { ...base, messages: [...messages, nudge] as unknown as Prisma.InputJsonValue }))) {
        return saveStopped(run, base, lastText)
      }
      return { autoContinue: true, status: "RUNNING" }
    }
    note = `\n\n${forwardMissed ? NOTHING_FORWARDED_NOTE : NOTHING_WRITTEN_NOTE}`
  }
  // 전달된 요청의 번호가 답에 없으면 붙인다 — 사용자가 번호로 다시 물을 수 있게
  const numbersLine = missingNumbersLine(lastText, forwardedNumbers(messages))
  if (numbersLine) note = `\n\n${numbersLine}${note}`

  const question = await runQuestionText(run)
  const answer = (lastText || "관련 내용을 찾지 못했습니다.") + note
  const sources = (run.sources as unknown as AskSource[]) ?? []
  const saved = await prisma.omnisQuery.create({
    data: { userId: run.userId, question, answer, sources: sources as unknown as Prisma.InputJsonValue },
  })
  await writeActivity({ userId: run.userId, action: "omnis.asked", entity: "OMNIS_QUERY", entityId: saved.id, title: `질문: ${question}` })
  await postOmnisMessage(run.roomId, answer, saved.id)
  await prisma.agentRun.update({ where: { id: runId }, data: { ...base, status: "DONE" } })
  await dispatchAgentPushSafe({ roomId: run.roomId, userId: run.userId, kind: "answer", text: answer })
  await endRun(run, "DONE", answer)
  return { autoContinue: false, status: "DONE" }
}

