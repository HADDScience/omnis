// 옴니스 코어 글마다 처리(C2) — 사람이 글을 쓰면 응답 뒤(after)에서 그 글 하나를 분류한다. OMNIS_COLLECT = off(기본) | dry | on.
// 설계: 옴니스 코어 수집 설계 2판(2026-12-04) C-1 · C-6 C2 행, 실제 14일 재현 보고서(2026-12-04) §5.
//
// 흐름: 원천 확인(OMNIS_CLASSIFY_SOURCES 와 같은 조건) → 글분류 시스템 월 상한 → 앞 글 맥락 → 단계 A 거르기 →
// 잠금(글마다 실행 기록 한 줄을 먼저 만든다) → 사실 뽑기 · 칸 채우기(새벽 분류와 같은 pipeline) → 반영(on 만, 지금처럼 새 제안) → 실행 기록.
//
// 새벽 분류는 끄지 않는다. 글마다 처리가 본 글은 같은 실행 기록(classify.run)의 seen 에 남아 새벽 분류가 건너뛴다.
// 놓친 글 — 시스템 상한을 넘은 달의 글, 40초를 넘긴 글, 잠금 뒤 멈춘 글, 큐로 보낸 옴니스 글 — 은 새벽 분류가 받는다.
import { prisma } from "@/lib/db"
import { runAfterResponse } from "@/lib/after-response"
import { classifySpend, loadBudget } from "@/lib/ai-budget"
import { COLLECT_FEATURE, collectBudgetOpen } from "@/lib/ai-budget-rules"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { fieldsOf } from "@/lib/record-payload"
import { flag, flagEnv } from "@/lib/flags"
import { geminiCaller } from "../classify"
import { classifyConfig } from "../classify/config"
import { dropReason, type ClassifyMsg } from "../classify/filter"
import { classify, type Caller } from "../classify/pipeline"
import { CLASSIFY_ENTITY, CLASSIFY_RUN_ACTION, loadClassifyInput, sourceWhere } from "../classify/source"
import { applyActions, writeRunLog } from "../classify/store"
import { COLLECT_LIMIT_MS, CONTEXT, collectMode } from "./config"
import { pickContext } from "./context"
import { relateSwitch, type RelateCandidate } from "./relate"
import { gatewayJev, JEV_MODEL, type JevCall } from "./jev"

export { collectMode } from "./config"

/** 글 쓰기 라우트가 after 를 걸지 — 스위치(lib/flags.ts, 30초 캐시)가 off 가 아니면 */
export const collectOn = async () => collectMode(await flag("OMNIS_COLLECT")) !== "off"

const DAY_MS = 86_400_000

/** 글분류 시스템 상한을 넘어 건너뛴 까닭 — 새벽 분류가 받는다 */
export const SYSTEM_LIMIT = "시스템 상한"

/** 이번 달 글마다 처리 누적이 글분류 시스템 월 상한(ai_budget.collectMonthlyKrw) 미만인가 */
async function collectBudgetOpenNow(now: Date): Promise<boolean> {
  const [b, spent] = await Promise.all([loadBudget(), classifySpend(now)])
  return collectBudgetOpen(spent.collectKrw, b)
}

import { collectRunId } from "./ids"
import { importCompare, isKakaoImport } from "./backlog-rules"
export { collectRunId } from "./ids"

const SELECT = {
  id: true,
  content: true,
  createdAt: true,
  roomId: true,
  taskId: true,
  authorId: true,
  author: { select: { name: true } },
  externalSpeaker: { select: { name: true } },
  task: { select: { name: true } },
  room: { select: { id: true, kind: true } },
  sourceId: true,
} as const

type Row = {
  id: string
  content: string
  createdAt: Date
  author: { name: string }
  externalSpeaker: { name: string } | null
  task: { name: string } | null
  room: { id: string; kind: string }
}
const toMsg = (m: Row): ClassifyMsg => ({ id: m.id, at: m.createdAt, author: m.externalSpeaker?.name ?? m.author.name, content: m.content, task: m.task?.name ?? null, room: m.room })

export interface CollectOut {
  runId: string | null
  /** 하지 않은 까닭 — 했으면 null */
  skipped: string | null
  outcomes?: Record<string, number>
  /** 사실 뽑기에 넣은 앞 글 수 */
  context?: number
  /** 이번에 본 글 — 새벽 분류가 건너뛴다 */
  seen?: string[]
}

/** 앞 글 맥락 후보 — 같은 업무 스레드 · 최근 전사방 공지 · 같은 방 최근 글. 옴니스의 답(system)은 근거가 아니라 넣지 않는다 */
async function loadContextCandidates(m: { createdAt: Date; roomId: string; taskId: string | null }) {
  const base = { createdAt: { gte: new Date(m.createdAt.getTime() - CONTEXT.days * DAY_MS), lt: m.createdAt }, kind: "NORMAL" as const, deletedAt: null, authorId: { not: SYSTEM_USER_ID } }
  const desc = { createdAt: "desc" as const }
  const [thread, notices, room] = await Promise.all([
    m.taskId ? prisma.chatMessage.findMany({ where: { ...base, taskId: m.taskId }, orderBy: desc, take: CONTEXT.thread * 2, select: SELECT }) : Promise.resolve([]),
    prisma.chatMessage.findMany({
      where: { ...base, room: { kind: "COMPANY" }, OR: ["공지", "안내", "알림"].map((w) => ({ content: { contains: w } })) },
      orderBy: desc,
      take: 20,
      select: SELECT,
    }),
    prisma.chatMessage.findMany({ where: { ...base, roomId: m.roomId }, orderBy: desc, take: CONTEXT.room * 2, select: SELECT }),
  ])
  return { thread: thread.map(toMsg), notices: notices.map(toMsg), room: room.map(toMsg) }
}

/**
 * 관계 가리기의 비교 대상 — 연혁(앞뒤 2년 · 날짜 없는 것), 연혁 제안(대기 · 거절 · 채택했지만 연혁이 없는 것, 최근 180일).
 * 채택돼 연혁이 생긴 제안은 연혁 쪽으로 본다(같은 것을 두 번 넣지 않게)
 */
export async function loadRelatePool(now: Date): Promise<RelateCandidate[]> {
  const [records, props] = await Promise.all([
    prisma.companyRecord.findMany({
      where: { OR: [{ startsOn: { gte: new Date(now.getTime() - 730 * DAY_MS), lte: new Date(now.getTime() + 730 * DAY_MS) } }, { startsOn: null }] },
      select: { id: true, title: true, startsOn: true, kind: true, organizer: true, periodRaw: true },
    }),
    prisma.proposal.findMany({
      where: { typeKey: "record", op: "create", status: { in: ["pending", "rejected", "accepted", "auto_applied"] }, objectId: null, createdAt: { gte: new Date(now.getTime() - 180 * DAY_MS) } },
      select: { id: true, status: true, payload: true },
    }),
  ])
  return [
    ...records.map((r) => ({ ref: { kind: "record" as const, id: r.id }, title: r.title, date: r.startsOn, kind: r.kind, organizer: r.organizer, periodRaw: r.periodRaw })),
    ...props.map((p) => {
      const f = fieldsOf(p.payload)
      return { ref: { kind: "proposal" as const, id: p.id, status: p.status }, title: f.title, date: f.occurredOn, kind: f.kind, organizer: f.organizer, periodRaw: f.periodRaw }
    }),
  ]
}

/**
 * 글 하나 처리. 라우트가 응답 뒤(after)에서 부른다 — 오류를 던지지 않게 부르는 쪽이 catch 한다.
 * deps 는 시험용(가짜 모델 · 시각 · 상한 건너뛰기).
 */
export async function collectMessage(
  messageId: string,
  deps: {
    caller?: Caller
    jev?: JevCall
    now?: Date
    env?: Record<string, string | undefined>
    skipBudget?: boolean
    /** 밀린 글 처리(./backlog.ts)가 넘기는 마감 — 함수 수명 안에서 끝내게 */
    deadline?: number
  } = {}
): Promise<CollectOut> {
  const env = deps.env ?? (await flagEnv())
  const mode = collectMode(env.OMNIS_COLLECT)
  if (mode === "off") return { runId: null, skipped: "off" }
  const deadline = Math.min(deps.deadline ?? Infinity, Date.now() + COLLECT_LIMIT_MS)
  const cfg = { ...classifyConfig(env), mode }
  const now = deps.now ?? new Date()

  // 원천 — 새벽 분류와 같은 조건(수집이 켜진 방, 켜 두면 옴니스 1:1 방의 본인 글). 수집을 끈 방 · 옴니스 답은 여기서 끝난다
  const msg = await prisma.chatMessage.findFirst({ where: { AND: [{ id: messageId, kind: "NORMAL", deletedAt: null }, sourceWhere(cfg.sources)] }, select: SELECT })
  if (!msg) return { runId: null, skipped: "원천 밖" }
  // 카톡 이식 글도 전사방 글이다(2026-12-15 정우창 — 따로 원천을 두지 않는다). 이식 표시는 통계용 꼬리표(imported)로만.
  // dry 동안 이식 글은 새벽 분류와 서로 건드리지 않는다 — 새벽 분류가 본 글도 보고, 이 실행이 본 글(seen)을 남기지 않는다.
  // 이식 글은 지금 새벽 분류(on) · 이식 구조화가 다루고 있어, dry 비교 때문에 그쪽이 멈추면 안 된다(전환은 정우창이 따로 정한다)
  const imported = isKakaoImport(msg.sourceId)
  // OMNIS_COLLECT 가 on 이어도 이식 글은 반영하지 않는다(brief 「카톡 원천은 on 이어도 따로 막는 장치는 유지」) — 전환은 정우창이 정한다
  const runMode = imported ? ("dry" as const) : mode
  const besideNightly = imported
  // 비용은 시스템 몫(2026-12-14 정우창 — 사용자 결정 3 「글쓴이 몫」 을 바꿨다). 글분류 시스템 월 상한을 넘었으면 새벽 분류(회사 몫)가 받는다
  if (!deps.skipBudget && !(await collectBudgetOpenNow(now))) return { runId: null, skipped: SYSTEM_LIMIT }

  const target = toMsg(msg)
  const context = pickContext(target, await loadContextCandidates(msg))
  const input = await loadClassifyInput(prisma, {
    since: msg.createdAt,
    until: new Date(msg.createdAt.getTime() + 1),
    now,
    lookbackDays: cfg.lookbackDays,
    sources: cfg.sources,
    onlyIds: [msg.id],
  })
  if (input.msgs.length === 0) return { runId: null, skipped: "원천 밖" }
  // 단계 A 를 먼저 — 시스템 글 · 이미 본 글 · (맥락이 없으면) 짧은 글은 실행 기록 없이 끝낸다
  const why = dropReason(input.msgs[0], { minChars: cfg.minChars, used: input.used, seen: besideNightly ? new Set<string>() : input.seen, keepShort: context.length > 0 })
  if (why) return { runId: null, skipped: why }
  if (input.monthKrw >= (await loadBudget()).monthlyKrw) return { runId: null, skipped: "회사 월 예산 초과" }

  // 잠금 — 실행 기록 줄을 먼저 만든다. 이미 있으면(다른 요청이 처리 중이거나 처리했다) 손대지 않는다.
  // 이 줄에는 seen 이 없어, 여기서 멈추면 새벽 분류가 이 글을 받는다
  const runId = collectRunId(msg.id)
  const tag = imported ? { imported: "kakao" } : {}
  try {
    await prisma.activityLog.create({
      data: { id: runId, userId: null, action: CLASSIFY_RUN_ACTION, entity: CLASSIFY_ENTITY, entityId: runMode, title: `글마다 ${runMode} · 처리 중`, metadata: { trigger: "collect", messageId: msg.id, ...tag } },
    })
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") return { runId: null, skipped: "이미 처리함" }
    throw err
  }

  // 관계 가리기(C3) — 켜져 있으면(기본 jev) 규칙(isSameEvent) 대신 이미 있는 것과 견준다. jev 는 실패한 건만 Gemini 로
  const relate = relateSwitch(env.OMNIS_COLLECT_RELATE)
  const relatePool = relate !== "off" ? await loadRelatePool(now) : undefined
  const relateJev = relate === "jev" ? recordedJev(deps.jev ?? gatewayJev()) : undefined
  const res = await classify({ ...input, context }, { ...cfg, mode: runMode }, deps.caller ?? geminiCaller(cfg, COLLECT_FEATURE), { mode: runMode, now, deadline, relatePool, relateJev })
  const applied = runMode === "on" ? await applyActions(res, runId) : null
  const logged = besideNightly ? { ...res, seen: [] } : res
  // 이식 글은 이식이 붙인 업무 카드와 수집 판정을 나란히(비교 칸 — id · 건수만)
  await writeRunLog(runId, logged, applied, "collect", undefined, {
    label: "글마다",
    meta: { messageId: msg.id, context: context.map((m) => m.id), ...tag, ...(imported ? { compare: importCompare(msg.taskId, res) } : {}) },
  })
  return { runId, skipped: null, outcomes: res.outcomes as Record<string, number>, context: context.length, seen: logged.seen }
}

/**
 * Jev 비용도 시스템 몫으로 남긴다 — AiUsage feature classify.collect · userId 없음(글분류 시스템 월 상한 · 회사 월 누적에 들어간다).
 * 기록이 실패해도 판정은 그대로 쓴다
 */
export function recordedJev(call: JevCall): JevCall {
  return async (q) => {
    const out = await call(q)
    await prisma.aiUsage
      .create({
        data: {
          vendor: "typesafe",
          model: JEV_MODEL,
          feature: COLLECT_FEATURE,
          inputTokens: out.inputTokens,
          outputTokens: out.outputTokens,
          costUsd: out.costUsd,
          costKrw: out.costKrw,
          userId: null,
        },
      })
      .catch((err) => console.error("[collect] Jev 사용량 기록 실패", err))
    return out
  }
}

/** 글 쓰기 뒤 처리의 기한 — 글 쓰기 라우트 수명(60초) 안. 한 글(최대 40초)이 겨우 들어간다 */
export const AFTER_POST_MS = 55_000

/** 그 글이 있는 방의 차례를 돈다(./backlog.ts collectRoom) — 앞에 밀린 글이 있으면 그 글부터 */
async function collectRoomOf(messageId: string): Promise<unknown> {
  const msg = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { roomId: true } })
  if (!msg) return null
  const { collectRoom } = await import("./backlog")
  return collectRoom(msg.roomId, { deadline: Date.now() + AFTER_POST_MS })
}

/**
 * 수집 입구 — 글 쓰기 길(lib/chat-post · lib/chat-people · 업무 만들기 · 옴니스 질문)이 저장 뒤에 부른다.
 * off 면 아무것도 하지 않고, 오류는 기록만 한다. 원천 밖 방이면 collectRoom 이 잠금 없이 돌아간다.
 * 스위치는 collectOn 과 같은 곳(Global Config → 환경변수 → 기본값)에서 읽는다. 환경변수만 보면 Global Config 의 dry 가 먹지 않는다(12/4~12/15 운영에서 한 번도 안 돈 까닭).
 * run 은 시험용
 */
export async function collectAfterPost(messageId: string, run: (id: string) => Promise<unknown> = collectRoomOf): Promise<void> {
  if (!(await collectOn())) return
  await run(messageId).catch((err) => console.error("[collect] 글마다 처리 실패", { messageId, err: err instanceof Error ? err.name : "error" }))
}

/** 응답 뒤로 넘긴다 — 글 쓰기 함수 안에서 부른다(요청 밖이면 그 자리에서 돌리고 기다리지 않는다) */
export function queueCollect(messageId: string): void {
  runAfterResponse("collect", () => collectAfterPost(messageId))
}
