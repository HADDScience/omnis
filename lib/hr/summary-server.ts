// 지원자 AI 요약 만들기 · 저장 — 지원 동기 + 첨부 PDF 글자(unpdf) → 모델(lib/ai-models.ts 의 hr_summary) → JobApplicationSummary.
// 접수가 끝나면 응답 뒤에 저절로 한 번(lib/hr/intake.ts), 지원서 화면에서 다시 만들 수 있다(app/api/hr/applications/[id]/summary).
// 규칙 · 프롬프트 · 출력 검사는 ./summary.ts. 모델에는 연락처 · 이메일 · 주민번호 모양을 가린 글만 보낸다. OpenAI 는 store:false 로 부른다.
import { generateText } from "ai"
import { extractText } from "unpdf"
import { prisma } from "@/lib/db"
import { writeActivity } from "@/lib/api"
import { checkBudgetAlertsSoon } from "@/lib/ai-budget-alerts"
import { modelFor, modelKey } from "@/lib/ai-models"
import { costOf } from "@/lib/ai-pricing"
import { realModel } from "@/lib/agent/model"
import { getApplicationFile } from "./storage"
import { loadJobTracks } from "./job-tracks"
import { SLOT_LABEL } from "./rules"
import { parseSummary, prepareDocs, summaryPrompt, type SummaryDoc } from "./summary"

/** PDF 하나를 메모리에 올리는 상한 — 포트폴리오는 30MB 까지 받지만 글자 뽑기에는 이만큼만 연다 */
const READ_MAX_BYTES = 32 * 1024 * 1024

export type SummaryOutcome =
  | { ok: true; summaryId: string }
  | { ok: false; status: number; error: string }

async function readAll(stream: NodeJS.ReadableStream): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  for await (const c of stream) chunks.push(typeof c === "string" ? Buffer.from(c) : (c as Buffer))
  return Buffer.concat(chunks)
}

async function pdfText(objectKey: string): Promise<{ text: string | null; note?: string }> {
  try {
    const res = await getApplicationFile(objectKey)
    const bytes = await readAll(res.body)
    const { text } = await extractText(bytes, { mergePages: true })
    return { text: typeof text === "string" ? text : "" }
  } catch (e) {
    console.error("[hr-summary] PDF 읽기 실패", e instanceof Error ? e.message : e)
    return { text: null, note: "파일을 읽지 못함" }
  }
}

/** 지원서 한 장의 요약을 만들어 저장한다(있으면 바꾼다). userId 는 누른 사람 — 접수 때 저절로 돌면 null */
export async function generateApplicationSummary(id: string, userId: string | null): Promise<SummaryOutcome> {
  const app = await prisma.jobApplication.findUnique({
    where: { id },
    select: {
      id: true, code: true, stage: true, purgedAt: true, jobSlug: true, jobTitle: true, interests: true, motivation: true,
      files: { select: { slot: true, objectKey: true, size: true, receivedBytes: true, deletedAt: true } },
    },
  })
  if (!app || app.stage === "RECEIVING" || app.purgedAt || !app.code) return { ok: false, status: 404, error: "없는 지원서입니다" }

  const docs: SummaryDoc[] = [{ label: "지원 동기", text: app.motivation ?? "" }]
  const files = app.files.filter((f) => !f.deletedAt).sort((x, y) => (x.slot === "RESUME" ? 0 : 1) - (y.slot === "RESUME" ? 0 : 1))
  for (const f of files) {
    const label = SLOT_LABEL[f.slot]
    if (f.receivedBytes !== f.size) docs.push({ label, text: null, note: "업로드가 끝나지 않은 파일" })
    else if (f.size > READ_MAX_BYTES) docs.push({ label, text: null, note: `${Math.round(f.size / 1024 / 1024)}MB 라 열지 않음` })
    else docs.push({ label, ...(await pdfText(f.objectKey)) })
  }
  const { blocks, sources } = prepareDocs(docs)
  if (!blocks.length) return { ok: false, status: 422, error: "읽을 수 있는 서류가 없습니다" }

  const tracks = await loadJobTracks(app.jobSlug)
  const choice = modelFor("hr_summary")
  const key = modelKey(choice)
  const r = await generateText({
    model: await realModel(choice),
    reasoning: choice.reasoning,
    ...(choice.vendor === "openai" ? { providerOptions: { openai: { store: false } } } : {}),
    messages: [{ role: "user", content: summaryPrompt({ jobTitle: app.jobTitle, tracks, interests: app.interests, blocks }) }],
  })
  const usage = {
    inputTokens: r.usage.inputTokens ?? 0,
    cachedInputTokens: r.usage.inputTokenDetails.cacheReadTokens ?? 0,
    outputTokens: r.usage.outputTokens ?? 0,
  }
  const cost = costOf(key, usage)
  await prisma.aiUsage.create({
    data: {
      vendor: choice.vendor, model: choice.model, feature: "hr_summary",
      ...usage, reasoningTokens: r.usage.outputTokenDetails.reasoningTokens ?? 0,
      costUsd: cost.usd, costKrw: cost.krw, userId,
    },
  })
  await checkBudgetAlertsSoon()

  const parsed = parseSummary(r.text, tracks)
  if (!parsed) {
    console.error("[hr-summary] 모델 출력을 쓰지 못함", app.id)
    return { ok: false, status: 502, error: "요약을 만들지 못했습니다. 다시 시도해 주세요" }
  }
  const data = { ...parsed, sources: sources as unknown as object, model: key, createdById: userId }
  const saved = await prisma.jobApplicationSummary.upsert({
    where: { applicationId: app.id },
    create: { applicationId: app.id, ...data },
    update: data,
    select: { id: true },
  })
  await writeActivity({
    userId,
    action: "hr.application.summary",
    entity: "job_application",
    entityId: app.id,
    title: `지원서 AI 요약: ${app.code}`,
    metadata: { model: key, costKrw: Number(cost.krw) },
  })
  return { ok: true, summaryId: saved.id }
}

/** 접수 직후 — 실패해도 접수는 그대로다. 지원서 화면에서 다시 만들 수 있다 */
export async function generateApplicationSummarySafe(id: string): Promise<void> {
  try {
    const r = await generateApplicationSummary(id, null)
    if (!r.ok) console.error("[hr-summary] 저절로 만들기 실패", id, r.error)
  } catch (e) {
    console.error("[hr-summary] 저절로 만들기 실패", id, e instanceof Error ? e.message : e)
  }
}
