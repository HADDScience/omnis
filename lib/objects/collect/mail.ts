// 글마다 처리(C2)의 메일 원천 — 메일 가져오기가 새 MailMessage 를 저장한 뒤(after) 새로 온 메일 하나씩을 채팅 글과 같은 pipeline 에 넣는다.
// 2026-12-15 정우창 결정: dry 로만(OMNIS_COLLECT 가 on 이어도 메일은 제안을 만들지 않는다), 대상은 사람 대상 스위치 collect.mail.users,
// 원천 스위치는 OMNIS_CLASSIFY_SOURCES 에 mail. 받은 · 보낸 메일, 광고 · 알림 거르기, 첨부 빼고 새로 쓴 본문만.
// 메일에서 나온 것은 메일 주인에게만 — 실행 기록(ActivityLog)에는 메일 id · 건수 · 판정만 남긴다(제목 · 본문 · 인용 · 까닭 없음).
// 비용은 글분류 시스템 월 상한(채팅 글마다 처리와 같은 몫).
import { prisma } from "@/lib/db"
import { runAfterResponse } from "@/lib/after-response"
import { classifySpend, loadBudget } from "@/lib/ai-budget"
import { COLLECT_FEATURE, collectBudgetOpen } from "@/lib/ai-budget-rules"
import { flagEnv, people } from "@/lib/flags"
import { geminiCaller } from "../classify"
import { classifyConfig } from "../classify/config"
import { dropReason, type ClassifyMsg } from "../classify/filter"
import { classify, type Caller } from "../classify/pipeline"
import { CLASSIFY_ENTITY, CLASSIFY_RUN_ACTION, loadClassifyInput } from "../classify/source"
import { writeRunLog } from "../classify/store"
import { COLLECT_LIMIT_MS, collectMode } from "./config"
import { collectMailRunId } from "./ids"
import { loadRelatePool, recordedJev } from "./index"
import { gatewayJev, type JevCall } from "./jev"
import { incrementalFolders, MAIL_FRESH_MS, mailCatchUp, mailCollectFor, mailContent, mailFresh, mailNoise, mailSafeResult } from "./mail-rules"
import { relateSwitch } from "./relate"

export const MAIL_PEOPLE_KEY = "collect.mail.users"

/** 한 번 가져오기 뒤에 처리할 메일 수 상한 — after 는 라우트 시간(60초) 안에서 돈다 */
const PER_SYNC = 5
/** 가져오기 뒤에 살펴볼 하루 안 메일 수 상한 */
const CATCH_UP_ROWS = 80
/** 가져오기 한 번의 after 전체 시간 */
const AFTER_LIMIT_MS = 50_000

export interface MailCollectOut {
  runId: string | null
  skipped: string | null
  outcomes?: Record<string, number>
}

/** 메일 원천이 켜졌고 이 사람이 대상인가 — 스위치(30초 캐시)만 읽는다 */
export async function mailCollectOn(userId: string, env?: Record<string, string | undefined>): Promise<boolean> {
  const e = env ?? (await flagEnv())
  if (collectMode(e.OMNIS_COLLECT) === "off") return false
  if (!classifyConfig(e).sources.includes("mail")) return false
  return mailCollectFor(await people(MAIL_PEOPLE_KEY), userId)
}

/** 메일 하나 처리 — 늘 dry. deps 는 시험용 */
export async function collectMail(
  mailMessageId: string,
  deps: { caller?: Caller; jev?: JevCall; now?: Date; env?: Record<string, string | undefined>; skipBudget?: boolean; deadline?: number; mailPeople?: { ids: string[]; all: boolean } } = {}
): Promise<MailCollectOut> {
  const env = deps.env ?? (await flagEnv())
  if (collectMode(env.OMNIS_COLLECT) === "off") return { runId: null, skipped: "off" }
  const mode = "dry" as const
  const cfg = { ...classifyConfig(env), mode }
  if (!cfg.sources.includes("mail")) return { runId: null, skipped: "원천 밖" }
  const now = deps.now ?? new Date()
  const deadline = Math.min(deps.deadline ?? Infinity, Date.now() + COLLECT_LIMIT_MS)

  const m = await prisma.mailMessage.findUnique({
    where: { id: mailMessageId },
    select: { id: true, userId: true, folder: true, subject: true, fromAddress: true, fromName: true, text: true, html: true, date: true },
  })
  if (!m) return { runId: null, skipped: "없음" }
  if (!mailCollectFor(deps.mailPeople ?? (await people(MAIL_PEOPLE_KEY)), m.userId)) return { runId: null, skipped: "대상 밖" }
  if (!mailFresh(m.date, now)) return { runId: null, skipped: "옛 메일" }
  const noise = mailNoise({ folder: m.folder, fromAddress: m.fromAddress, subject: m.subject, text: m.text })
  if (noise) return { runId: null, skipped: noise }
  if (!deps.skipBudget) {
    const [b, spent] = await Promise.all([loadBudget(), classifySpend(now)])
    if (!collectBudgetOpen(spent.collectKrw, b)) return { runId: null, skipped: "시스템 상한" }
  }

  const { content, body } = mailContent(m)
  if (!body) return { runId: null, skipped: "새로 쓴 본문 없음" }
  const msg: ClassifyMsg = {
    id: m.id,
    at: m.date,
    author: m.folder === "SENT" ? ((await prisma.user.findUnique({ where: { id: m.userId }, select: { name: true } }))?.name ?? "나") : m.fromName || m.fromAddress,
    content,
    task: null,
    // 방이 아니다 — 근거 범위가 room:mail-<주인> 이라 전사에 열리지 않는다(dry 라 제안은 만들지 않는다)
    room: { id: `mail-${m.userId}`, kind: "MAIL" },
  }
  const input = await loadClassifyInput(prisma, { since: m.date, until: new Date(m.date.getTime() + 1), now, lookbackDays: cfg.lookbackDays, sources: cfg.sources, msgs: [msg] })
  const why = dropReason(msg, { minChars: cfg.minChars, used: input.used, seen: input.seen })
  if (why) return { runId: null, skipped: why }
  if (input.monthKrw >= (await loadBudget()).monthlyKrw) return { runId: null, skipped: "회사 월 예산 초과" }

  // 잠금 — 채팅 글(collect-<글 id>)과 겹치지 않는 id. 제목에도 메일 내용을 넣지 않는다
  const runId = collectMailRunId(m.id)
  const meta = { trigger: "collect", source: "mail", mailMessageId: m.id, ownerId: m.userId, folder: m.folder }
  try {
    await prisma.activityLog.create({
      data: { id: runId, userId: null, action: CLASSIFY_RUN_ACTION, entity: CLASSIFY_ENTITY, entityId: mode, title: `메일 ${mode} · 처리 중`, metadata: meta },
    })
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return { runId: null, skipped: "이미 처리함" }
    throw err
  }

  // 관계 가리기 — 채팅 글마다 처리와 같다(스위치 OMNIS_COLLECT_RELATE, 기본 jev · 실패한 건만 Gemini)
  const relate = relateSwitch(env.OMNIS_COLLECT_RELATE)
  const relatePool = relate !== "off" ? await loadRelatePool(now) : undefined
  const relateJev = relate === "jev" ? recordedJev(deps.jev ?? gatewayJev()) : undefined
  const res = await classify({ ...input, context: [] }, cfg, deps.caller ?? geminiCaller(cfg, COLLECT_FEATURE), { mode, now, deadline, relatePool, relateJev })
  await writeRunLog(runId, mailSafeResult(res), null, "collect", undefined, { label: "메일", meta })
  return { runId, skipped: null, outcomes: res.outcomes as Record<string, number> }
}

/** 가져오기 전에 — 메일 원천을 볼 사람이면 지금 상태(어느 폴더가 「새 메일만 받는」 가져오기인가)를 잡아 둔다. 아니면 null */
export async function mailCollectBefore(userId: string): Promise<{ startedAt: Date; folders: string[] } | null> {
  try {
    if (!(await mailCollectOn(userId))) return null
    const acc = await prisma.mailAccount.findUnique({ where: { userId }, select: { syncState: true, lastSyncAt: true } })
    const folders = incrementalFolders(acc?.syncState ?? null, acc?.lastSyncAt ?? null)
    return folders.length ? { startedAt: new Date(), folders } : null
  } catch (err) {
    console.error("[collect:mail] 가져오기 전 확인 실패", err)
    return null
  }
}

/**
 * 메일 가져오기 한 번을 감싼다(lib/mail/service.ts syncMail) — 가져오기 전 상태를 잡아 두고, 새로 저장한 메일이 있으면 응답 뒤에 본다.
 * 2026-12-15: 메일 탭 라우트에만 걸려 있어 nav 점(/api/mail/unread)이 먼저 가져간 메일을 놓쳤다. 메일 하나에 한 번은 collectMailRunId 잠금이 지킨다
 */
export async function withMailCollect<T extends { added: number }>(
  userId: string,
  sync: () => Promise<T>,
  deps: {
    before?: (userId: string) => Promise<{ startedAt: Date; folders: string[] } | null>
    after?: (userId: string, before: { startedAt: Date; folders: string[] }) => Promise<void>
    defer?: (label: string, task: () => Promise<unknown>) => void
  } = {}
): Promise<T> {
  const before = await (deps.before ?? mailCollectBefore)(userId)
  const out = await sync()
  if (before && out.added > 0) {
    const run = deps.after ?? collectMailAfterSync
    try {
      ;(deps.defer ?? runAfterResponse)("collect:mail", () => run(userId, before))
    } catch (err) {
      console.error("[collect:mail] 응답 뒤 처리를 걸지 못함", err instanceof Error ? err.name : "error")
    }
  }
  return out
}

/**
 * 가져오기 뒤(after) — 새 메일만 받는 폴더의, 보낸 날짜가 하루 안이고 아직 실행 기록이 없는 메일을 하나씩.
 * 이번 가져오기가 저장한 것이 먼저, 그다음 앞서 놓친 것(다른 길로 들어왔거나 응답 뒤 처리가 잘린 것) — 하루가 지나면 더 보지 않는다.
 * 광고 · 알림 주소는 고르기 전에 거른다(매번 다시 보지 않게). 메일 하나에 한 번은 collectMailRunId 잠금이 지킨다.
 * 첫 가져오기 · 이어 받기 · 다시 채우기 중인 폴더는 보지 않는다. 오류는 기록만(내용 없이)
 */
export async function collectMailAfterSync(userId: string, before: { startedAt: Date; folders: string[] }, run: (id: string, deps: { deadline: number }) => Promise<MailCollectOut> = collectMail): Promise<void> {
  const stop = Date.now() + AFTER_LIMIT_MS
  // 한 사람의 메일은 한 실행만 — 두 가져오기가 겹치면 뒤 것은 돌아가고, 남은 메일은 다음 가져오기가 받는다
  const { mailLockId, releaseLock, takeLock } = await import("./backlog")
  const lockId = mailLockId(userId)
  if (!(await takeLock(lockId, new Date()).catch(() => false))) {
    console.info("[collect:mail] 다른 처리가 도는 중 — 다음 가져오기에")
    return
  }
  try {
    const now = new Date()
    const rows = await prisma.mailMessage.findMany({
      where: { userId, folder: { in: before.folders }, date: { gte: new Date(now.getTime() - MAIL_FRESH_MS) } },
      orderBy: { date: "desc" },
      take: CATCH_UP_ROWS,
      select: { id: true, date: true, createdAt: true, folder: true, fromAddress: true, subject: true },
    })
    const done = await prisma.activityLog.findMany({ where: { id: { in: rows.map((r) => collectMailRunId(r.id)) } }, select: { id: true } })
    const picked = mailCatchUp(rows, { startedAt: before.startedAt, now, done: new Set(done.map((d) => d.id)) }).slice(0, PER_SYNC)
    for (const r of picked) {
      if (Date.now() > stop - 5_000) break
      const out = await run(r.id, { deadline: stop }).catch((err) => {
        console.error("[collect:mail] 처리 실패", { mailMessageId: r.id, err: err instanceof Error ? err.name : "error" })
        return null
      })
      if (out?.skipped) console.info("[collect:mail] 건너뜀", { mailMessageId: r.id, why: out.skipped })
    }
  } catch (err) {
    console.error("[collect:mail] 가져오기 뒤 처리 실패", err instanceof Error ? err.name : "error")
  } finally {
    await releaseLock(lockId)
  }
}
