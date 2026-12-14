// 작업용 컴퓨터 작업 1건의 순서 — 열기 · 진행 가져오기 · 끝내기 · 멈춤.
// 비용 때문에 중간에 멈추거나 「계속할까요」 를 묻지 않는다(2026-12-14 결정) — 세션 예산을 걸지 않고, 쓴 만큼 기록한다.
// 바깥(Anthropic API · DB · 채팅방 · 파일 저장)은 전부 주입한다: 운영은 store.ts · api.ts, 시험과 로컬 시범은 가짜 · 메모리.
// Workflow(workflow.ts)는 이 함수들을 단계로 부른다 — 인자는 작업 ID 뿐이라 비밀값이 Workflow 기록에 남지 않는다.
import { sessionCost, type SessionUsageLike, type WorkbenchCost } from "./pricing"
import { compactLines, idleOutcome, progressLine, type EventLike, type IdleOutcome } from "./progress"

/** NEEDS_BUDGET 은 옛 상태(2026-12-14 전, 1건 상한에 닿아 멈춘 작업) — 새로 만들지 않고, 남은 행은 멈춤으로 치운다 */
export type JobStatus = "QUEUED" | "RUNNING" | "NEEDS_BUDGET" | "DONE" | "FAILED" | "CANCELLED"

export interface Job {
  id: string
  userId: string
  roomId: string
  request: string
  model: string
  status: JobStatus
  sessionId: string | null
  vaultId: string | null
  tokenId: string | null
  /** 마지막으로 본 이벤트의 processed_at — 다음에는 그 뒤만 가져온다 */
  cursor: string | null
  /** 에이전트의 마지막 답(끝날 때 채팅방에 그대로) */
  lastMessage: string | null
  startedAt: Date | null
  costKrw: number
}

export interface OutputFile {
  id: string
  filename: string
  size: number
}

/** Anthropic Managed Agents 중 이 기능이 쓰는 것 — 운영 구현은 api.ts */
export interface WorkbenchApi {
  createVault(displayName: string): Promise<{ id: string }>
  addBearer(vaultId: string, mcpUrl: string, token: string): Promise<void>
  deleteVault(vaultId: string): Promise<void>
  createSession(p: { agentId: string; environmentId: string; vaultIds: string[]; title: string; text: string }): Promise<{ id: string }>
  listEvents(sessionId: string, afterProcessedAt: string | null): Promise<EventLike[]>
  getSession(sessionId: string): Promise<{ status: string; usage: SessionUsageLike | null }>
  interrupt(sessionId: string): Promise<void>
  listOutputs(sessionId: string): Promise<OutputFile[]>
  download(fileId: string): Promise<Buffer>
  deleteSession(sessionId: string): Promise<void>
}

/** 옴니스 쪽 — 운영 구현은 store.ts(prisma · NAS · 채팅방) */
export interface JobStore {
  get(jobId: string): Promise<Job>
  patch(jobId: string, data: Partial<Job> & { error?: string; finishedAt?: Date; cost?: WorkbenchCost; outputFileIds?: string[] }): Promise<void>
  /** 채팅방에 옴니스 글 한 개(여러 줄이면 한 글로) */
  post(job: Job, text: string): Promise<void>
  /** 결과 파일 하나를 옴니스 File 로 받아 채팅방 글에 붙인다 */
  saveOutput(job: Job, file: { name: string; bytes: Buffer }): Promise<{ ok: true; fileId: string } | { ok: false; reason: string }>
  recordUsage(job: Job, cost: WorkbenchCost): Promise<void>
  /** 끝난 작업 한 건의 기록 — 비용 · 시간 · 토큰 · 모델 · 요청 첫 줄 · 끝난 까닭. 크게 든 건은 그 상황까지(store.ts) */
  recordFinish(job: Job, f: JobFinish): Promise<void>
  /** 요청자 권한의 단기 MCP 토큰 — 원문은 vault 로만 간다 */
  mintToken(job: Job): Promise<{ token: string; tokenId: string }>
  revokeToken(tokenId: string): Promise<void>
}

export interface JobFinish {
  status: JobStatus
  /** done · timeout · cancelled · failed · needs_action */
  how: string
  cost: WorkbenchCost
  /** 작업을 켠 때부터 끝날 때까지 */
  ms: number
  files: number
}

/** 요청 첫 줄 — 기록 · 큰 실행 목록에 보일 한 줄(제목 「# …」 이면 그 제목) */
export function requestHeadline(request: string): string {
  const first = request.split("\n").map((l) => l.trim()).find(Boolean) ?? ""
  return first.replace(/^#+\s*/, "").slice(0, 200)
}

export interface RunnerDeps {
  api: WorkbenchApi
  store: JobStore
  agentId: string
  environmentId: string
  mcpUrl: string | null
  krwPerUsd: number
  maxMinutes: number
  now?: () => Date
  wait?: (ms: number) => Promise<void>
}

const won = (n: number) => `${Math.round(n).toLocaleString("ko-KR")}원`
const MAX_OUTPUT_FILES = 20

export async function openJob(jobId: string, d: RunnerDeps): Promise<{ ok: boolean }> {
  const job = await d.store.get(jobId)
  if (job.status !== "QUEUED") return { ok: job.status === "RUNNING" }
  let tokenId: string | null = null
  let vaultId: string | null = null
  try {
    const vaultIds: string[] = []
    if (d.mcpUrl) {
      const t = await d.store.mintToken(job)
      tokenId = t.tokenId
      const v = await d.api.createVault(`omnis-workbench ${job.id}`)
      vaultId = v.id
      await d.api.addBearer(v.id, d.mcpUrl, t.token)
      vaultIds.push(v.id)
    }
    const s = await d.api.createSession({
      agentId: d.agentId,
      environmentId: d.environmentId,
      vaultIds,
      title: `omnis ${job.id}`,
      text: job.request,
    })
    await d.store.patch(job.id, { status: "RUNNING", sessionId: s.id, vaultId, tokenId, startedAt: (d.now ?? (() => new Date()))() })
    await d.store.post(job, "🖥 작업용 컴퓨터를 켰습니다. 진행을 여기에 한 줄씩 남깁니다.")
    return { ok: true }
  } catch (e) {
    // 반쯤 만든 것을 치운다 — 토큰 · vault 가 남지 않게
    if (vaultId) await d.api.deleteVault(vaultId).catch(() => {})
    if (tokenId) await d.store.revokeToken(tokenId).catch(() => {})
    const reason = e instanceof Error ? e.message : String(e)
    await d.store.patch(job.id, { status: "FAILED", error: reason.slice(0, 1000), finishedAt: new Date() })
    await d.store.post(job, `⚠︎ 작업용 컴퓨터를 켜지 못했습니다: ${reason.slice(0, 200)}`)
    return { ok: false }
  }
}

export type PumpState = { state: "running" } | { state: "idle"; outcome: IdleOutcome } | { state: "timeout" }

/** 새 이벤트를 가져와 진행 한 줄로 남기고, 세션이 멈췄는지 본다 */
export async function pumpJob(jobId: string, d: RunnerDeps): Promise<PumpState> {
  const job = await d.store.get(jobId)
  if (!job.sessionId || job.status !== "RUNNING") return { state: "idle", outcome: "failed" }
  const events = await d.api.listEvents(job.sessionId, job.cursor)
  const lines: string[] = []
  let lastMessage = job.lastMessage
  let idle: string | undefined
  let cursor = job.cursor
  for (const e of events) {
    const l = progressLine(e)
    if (l) lines.push(l)
    if (e.type === "agent.message") {
      const t = (e.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim()
      if (t) lastMessage = t
    }
    if (e.type === "session.status_idle") idle = e.stop_reason?.type
    if (e.type === "session.status_running") idle = undefined
    if (e.processed_at) cursor = e.processed_at
  }
  const c = compactLines(lines)
  if (c.lines.length) await d.store.post(job, c.lines.join("\n") + (c.dropped ? `\n… 그 밖에 ${c.dropped}줄` : ""))
  await d.store.patch(job.id, { cursor, lastMessage })

  // 이벤트에 idle 이 없어도 세션 상태가 기준이다(이벤트를 놓쳤을 때)
  const s = await d.api.getSession(job.sessionId)
  // 도는 동안의 비용도 남긴다 — 사람별 월 예산 판정(service.ts monthSpend)이 도는 작업까지 센다
  if (s.usage) await d.store.patch(job.id, { cost: sessionCost(job.model, s.usage, d.krwPerUsd) })
  if (s.status === "terminated") return { state: "idle", outcome: "failed" }
  if (s.status === "idle" && idle) return { state: "idle", outcome: idleOutcome(idle) }
  const now = (d.now ?? (() => new Date()))()
  if (job.startedAt && now.getTime() - job.startedAt.getTime() > d.maxMinutes * 60_000) return { state: "timeout" }
  return { state: "running" }
}

/** 끝 — 결과 파일 받기 · 비용 기록 · 세션 · vault · 토큰 치우기 */
export async function finishJob(jobId: string, how: IdleOutcome | "timeout" | "cancelled", d: RunnerDeps): Promise<JobStatus> {
  const job = await d.store.get(jobId)
  if (!job.sessionId) return job.status

  if (how === "timeout" || how === "cancelled") await d.api.interrupt(job.sessionId).catch(() => {})

  // 결과 파일 — 목록에 뜨기까지 1~3초 걸린다(문서). 두 번 더 본다
  const wait = d.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  let outputs: OutputFile[] = []
  for (let i = 0; i < 3; i++) {
    outputs = await d.api.listOutputs(job.sessionId).catch(() => [])
    if (outputs.length || how !== "done") break
    await wait(2000)
  }
  const saved: string[] = []
  const problems: string[] = []
  for (const f of outputs.slice(0, MAX_OUTPUT_FILES)) {
    const bytes = await d.api.download(f.id)
    const r = await d.store.saveOutput(job, { name: f.filename, bytes })
    if (r.ok) saved.push(r.fileId)
    else problems.push(`${f.filename}: ${r.reason}`)
  }
  if (outputs.length > MAX_OUTPUT_FILES) problems.push(`파일이 ${outputs.length}개라 앞 ${MAX_OUTPUT_FILES}개만 받았습니다`)

  const s = await d.api.getSession(job.sessionId)
  const cost = sessionCost(job.model, s.usage, d.krwPerUsd)
  await d.store.recordUsage(job, cost)
  const status: JobStatus = how === "done" ? "DONE" : how === "cancelled" ? "CANCELLED" : "FAILED"
  const now = (d.now ?? (() => new Date()))()
  // 기록이 실패해도 치우기 · 알림은 끝까지 간다
  await d.store
    .recordFinish(job, { status, how, cost, ms: job.startedAt ? now.getTime() - job.startedAt.getTime() : 0, files: saved.length })
    .catch(() => {})

  // 치우기 — 세션 기록을 남기지 않는 것이 기본(결정 4번). 실패해도 끝까지 간다
  await d.api.deleteSession(job.sessionId).catch(() => {})
  if (job.vaultId) await d.api.deleteVault(job.vaultId).catch(() => {})
  if (job.tokenId) await d.store.revokeToken(job.tokenId).catch(() => {})

  const head =
    status === "DONE" ? "✅ 작업을 마쳤습니다." : status === "CANCELLED" ? "⏹ 작업을 멈췄습니다." : how === "timeout" ? "⚠︎ 시간이 너무 걸려 멈췄습니다." : "⚠︎ 작업이 끝나지 못했습니다."
  const body = [
    head,
    job.lastMessage ? `\n${job.lastMessage.slice(0, 3000)}` : "",
    `\n파일 ${saved.length}개 · 비용 ${won(cost.krw)} (입력 ${cost.inputTokens + cost.cacheWriteTokens + cost.cacheReadTokens} · 출력 ${cost.outputTokens} 토큰 · 실행 ${Math.round(cost.activeSeconds)}초)`,
    ...problems.map((p) => `- 받지 못함: ${p}`),
  ].join("")
  await d.store.post(job, body)
  await d.store.patch(job.id, { status, cost, outputFileIds: saved, finishedAt: new Date(), sessionId: null, vaultId: null, tokenId: null })
  return status
}
