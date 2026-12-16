// 「오늘 할 일」 덱 — 내가 담당 · 지시한 업무와 나를 부른 업무마다, 지금 내가 답할 것 · 정할 것 · 답 기다리는 것 · 하기로 한 것.
// 두 단계: ① 규칙(rules.ts threadItems)으로 후보를 만든다 ② 모델이 후보마다 열렸나 · 종류 · 보기 · 관련 한 줄을 고친다.
// 모델은 후보를 더하지 못한다. 모델이 실패하거나 꺼져 있으면(OMNIS_TODAY_MODEL=off) 규칙 결과를 그대로 쓴다.
// 설계: ~/work/omnis-reports/ask-dm-261216.md 「설계 — 오늘 할 일 뽑기」
import { z } from "zod"
import { prisma } from "@/lib/db"
import { callGemini } from "@/lib/ai"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import {
  actOf,
  addressBook,
  addressees,
  bodyOf,
  type Person as RoutePerson,
} from "@/lib/objects/classify/route-rules"
import {
  BRIEF_MAX_TASKS,
  itemKey,
  shortHash,
  sortItems,
  taskChip,
  threadItems,
  urgency,
  type ItemKind,
  type RuleItem,
  type ThreadMessage,
} from "./rules"
import type { Person, TodayItem, TodayTask } from "./types"

const DAY = 86_400_000
export const THREAD_DAYS = 21
const THREAD_TAKE = 40
const MENTION_DAYS = 14
const MODEL_LINES = 30

export const todayModelOn = () =>
  process.env.OMNIS_TODAY_MODEL !== "off" && !!process.env.GEMINI_API_KEY

type People = Map<string, Person>

async function loadPeople(): Promise<{
  people: People
  book: ReturnType<typeof addressBook>
}> {
  const rows = await prisma.user.findMany({
    where: { id: { not: SYSTEM_USER_ID } },
    select: {
      id: true,
      name: true,
      isActive: true,
      position: true,
      staffProfile: { select: { position: true } },
    },
  })
  const route: RoutePerson[] = rows
    .filter((u) => u.isActive)
    .map((u) => ({
      id: u.id,
      name: u.name,
      titles: [u.staffProfile?.position, ...(u.position ?? "").split(/[·,/]/)]
        .map((s) => (s ?? "").trim())
        .filter((s) => /^[가-힣]{2,4}$/.test(s)),
    }))
  return {
    people: new Map(rows.map((u) => [u.id, { id: u.id, name: u.name }])),
    book: addressBook(route),
  }
}

/** 내 업무 — 담당 · 지시(끝남 · 보관 제외) + 최근 14일 안에 나를 부른 글이 달린 업무 */
async function myTaskIds(userId: string, now: Date): Promise<string[]> {
  const own = await prisma.task.findMany({
    where: {
      archived: false,
      OR: [{ instructorId: userId }, { assignees: { some: { userId } } }],
    },
    select: { id: true, status: true },
  })
  const called = await prisma.chatMention.findMany({
    where: {
      type: "USER",
      userId,
      createdAt: { gte: new Date(now.getTime() - MENTION_DAYS * DAY), lte: now },
      message: { taskId: { not: null }, deletedAt: null },
    },
    select: { message: { select: { taskId: true } } },
  })
  const ids = new Set([
    ...own.map((t) => t.id),
    ...called.map((c) => c.message.taskId!).filter(Boolean),
  ])
  if (ids.size === 0) return []
  // 끝남으로 표시된 업무도 최근 21일 안에 글이 오갔으면 본다 — 이식한 업무는 대부분 끝남으로 들어와 있다(로컬 492건 중 489건)
  const since = new Date(now.getTime() - THREAD_DAYS * DAY)
  const talked = await prisma.chatMessage.groupBy({
    by: ["taskId"],
    where: { taskId: { in: [...ids] }, deletedAt: null, createdAt: { gte: since } },
  })
  const recent = new Set(talked.map((t) => t.taskId))
  const live = await prisma.task.findMany({
    where: { id: { in: [...ids] }, archived: false },
    select: { id: true, status: true },
  })
  return live.filter((t) => t.status !== "DONE" || recent.has(t.id)).map((t) => t.id)
}

interface Thread {
  task: {
    id: string
    name: string
    deadline: Date | null
    done: boolean
    instructorId: string
    assignees: string[]
  }
  messages: (ThreadMessage & { roomId: string; replyRoomId: string })[]
  lastAt: Date | null
  roomId: string | null
}

async function loadThread(
  taskId: string,
  now: Date,
  book: ReturnType<typeof addressBook>
): Promise<Thread | null> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      name: true,
      deadline: true,
      status: true,
      instructorId: true,
      assignees: { select: { userId: true } },
    },
  })
  if (!task) return null
  const rows = await prisma.chatMessage.findMany({
    where: {
      deletedAt: null,
      kind: "NORMAL",
      authorId: { not: SYSTEM_USER_ID },
      createdAt: { gte: new Date(now.getTime() - THREAD_DAYS * DAY), lte: now },
      OR: [{ taskId }, { taskLinks: { some: { taskId, removedAt: null } } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: THREAD_TAKE,
    select: {
      id: true,
      roomId: true,
      authorId: true,
      content: true,
      createdAt: true,
      mentions: { where: { type: "USER" }, select: { userId: true } },
    },
  })
  rows.reverse()
  const messages = rows
    .map((m) => {
      const text = bodyOf(m.content).trim()
      return {
        id: m.id,
        roomId: m.roomId,
        replyRoomId: m.roomId,
        authorId: m.authorId,
        at: m.createdAt,
        text,
        act: actOf(text),
        to: addressees(
          {
            authorId: m.authorId,
            content: text,
            mentions: m.mentions.map((x) => x.userId!).filter(Boolean),
          },
          book
        ),
      }
    })
    .filter((m) => m.text)
  const last = await prisma.chatMessage.findFirst({
    where: { taskId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, roomId: true },
  })
  return {
    task: {
      id: task.id,
      name: task.name,
      deadline: task.deadline,
      done: task.status === "DONE",
      instructorId: task.instructorId,
      assignees: task.assignees.map((a) => a.userId),
    },
    messages,
    lastAt: last?.createdAt ?? null,
    roomId: last?.roomId ?? messages[messages.length - 1]?.roomId ?? null,
  }
}

// ─── 모델 단계 ────────────────────────────────────────

const KIND_WORD: Record<ItemKind, string> = {
  answer: "답할 것",
  decide: "정할 것",
  wait: "답 기다리는 것",
  promise: "하기로 한 것",
}

const Verdict = z.object({
  id: z.string(),
  open: z.boolean(),
  kind: z.enum(["answer", "decide", "wait", "promise"]).catch("answer"),
  label: z.string().catch(""),
  options: z.array(z.string()).catch([]),
  multi: z.number().int().catch(0),
  note: z.string().catch(""),
})
type Verdict = z.infer<typeof Verdict>

const kstShort = (d: Date) => {
  const k = new Date(d.getTime() + 9 * 3600_000)
  return `${k.getUTCMonth() + 1}/${k.getUTCDate()} ${String(k.getUTCHours()).padStart(2, "0")}:${String(k.getUTCMinutes()).padStart(2, "0")}`
}

export function briefPrompt(
  me: Person,
  th: Thread,
  items: RuleItem[],
  people: People
): string {
  const lines = th.messages.slice(-MODEL_LINES)
  const idx = new Map(lines.map((m, i) => [m.id, i + 1]))
  const name = (id: string | null) => (id ? (people.get(id)?.name ?? "?") : "?")
  return [
    `업무 「${th.task.name}」 의 대화를 읽고, ${me.name} 님이 오늘 챙길 항목이 아직 열려 있는지 판정해 주세요.`,
    "",
    "대화(시간 순):",
    ...lines.map(
      (m, i) =>
        `[${i + 1}] ${kstShort(m.at)} ${name(m.authorId)}: ${m.text.replace(/\s+/g, " ").slice(0, 400)}`
    ),
    "",
    "후보 항목:",
    ...items.map(
      (it) =>
        `- id=${itemKey(it.kind, it.messageId)} · ${KIND_WORD[it.kind]} · 원문 [${idx.get(it.messageId) ?? "?"}]`
    ),
    "",
    "후보마다 JSON 배열의 원소 하나로 답합니다:",
    '{"id": 후보 id, "open": 아직 열려 있으면 true, "kind": "answer"|"decide"|"wait"|"promise", "label": 정할 것이면 무엇을 고르는지 20자 안 한 줄 아니면 "", "options": 정할 것이면 대화에 실제로 나온 보기 2~4개 아니면 [], "multi": 고를 개수(보기 없으면 0), "note": 원문 뒤에 나온 관련 한 줄을 「12/7 이름: 말」 꼴로, 없으면 ""}',
    "규칙: 후보를 새로 만들지 않습니다. 대화에서 이미 답이 나왔거나 끝난 일이면 open=false. 보기와 관련 한 줄은 대화에 있는 말만 씁니다.",
  ].join("\n")
}

/** 모델 부르기 — 기본은 callGemini(하루 한도 · 사용량 기록). 점검 스크립트는 기록 없이 부르는 것을 넣는다 */
export type BriefCaller = (prompt: string, userId: string) => Promise<string>

const geminiBrief: BriefCaller = (prompt, userId) =>
  callGemini(prompt, "todaySheet", userId, 0.1, {
    json: true,
    maxOutputTokens: 2048,
    thinkingLevel: "MINIMAL",
  })

async function judge(
  me: Person,
  th: Thread,
  items: RuleItem[],
  people: People,
  call: BriefCaller | null
): Promise<Map<string, Verdict> | null> {
  if (!call || items.length === 0) return null
  try {
    const text = await call(briefPrompt(me, th, items, people), me.id)
    const arr = z.array(z.unknown()).parse(JSON.parse(text))
    const out = new Map<string, Verdict>()
    for (const x of arr) {
      const v = Verdict.safeParse(x)
      if (v.success) out.set(v.data.id, v.data)
    }
    return out
  } catch (e) {
    console.error(
      "[today/brief] 모델 판정 실패 — 규칙 결과를 쓴다",
      (e as Error).message
    )
    return null
  }
}

// ─── 덱 ───────────────────────────────────────────────

/** 이미 닫은 항목 — 답함 · 답 받았어요 · 해당 없음 */
async function closedRefs(userId: string): Promise<Set<string>> {
  const marks = await prisma.todayMark.findMany({
    where: { userId, action: { in: ["answered", "resolved", "dismiss"] } },
    select: { ref: true },
  })
  return new Set(marks.map((m) => m.ref))
}

export async function buildBriefDeck(
  userId: string,
  now: Date,
  opts: { call?: BriefCaller | null } = {}
): Promise<TodayTask[]> {
  const call = opts.call !== undefined ? opts.call : todayModelOn() ? geminiBrief : null
  const { people, book } = await loadPeople()
  const me = people.get(userId)
  if (!me) return []
  const closed = await closedRefs(userId)
  const tasks: { score: number; task: TodayTask }[] = []
  for (const taskId of await myTaskIds(userId, now)) {
    const th = await loadThread(taskId, now, book)
    if (!th || th.messages.length === 0) continue
    const rule = threadItems(
      th.messages,
      userId,
      { assignees: th.task.assignees, instructorId: th.task.instructorId },
      now,
      { wide: !!call }
    ).filter((i) => !closed.has(itemKey(i.kind, i.messageId)))
    if (rule.length === 0) continue
    const verdicts = await judge(me, th, rule, people, call)
    const items: TodayItem[] = []
    for (const r of rule) {
      const key = itemKey(r.kind, r.messageId)
      const v = verdicts?.get(key)
      if (v && !v.open) continue
      const kind: ItemKind = v?.kind ?? r.kind
      const options =
        kind === "decide" && v && v.options.length >= 2
          ? v.options.slice(0, 4)
          : null
      const src = th.messages.find((m) => m.id === r.messageId)!
      items.push({
        id: key,
        kind,
        messageId: r.messageId,
        roomId: src.roomId,
        author: people.get(r.authorId) ?? { id: r.authorId, name: "?" },
        to: r.toId ? (people.get(r.toId) ?? null) : null,
        at: r.at.toISOString(),
        text: r.text,
        label: kind === "decide" && v?.label ? v.label : null,
        options,
        multi: options
          ? Math.min(options.length, Math.max(1, v?.multi || 1))
          : null,
        note: v?.note || null,
      })
    }
    if (items.length === 0) continue
    const lastOther =
      [...th.messages].reverse().find((m) => m.authorId !== userId)?.at ?? null
    const chip = taskChip(th.task.deadline, lastOther, now, th.task.done)
    const byTime = items.map((item) => ({
      kind: item.kind,
      at: new Date(item.at),
      item,
    }))
    const sorted = sortItems(byTime).map((x) => x.item)
    const assignees = await prisma.user.findMany({
      where: { id: { in: th.task.assignees } },
      select: { name: true },
    })
    tasks.push({
      score: urgency({ items: byTime, chip }, now),
      task: {
        id: `tk_${shortHash(`${taskId}`)}`,
        taskId,
        title: th.task.name,
        roomId: th.roomId,
        due: th.task.deadline?.toISOString() ?? null,
        lastAt: th.lastAt?.toISOString() ?? null,
        assignees: assignees.map((a) => a.name),
        chip,
        items: sorted,
      },
    })
  }
  return tasks
    .sort((a, b) => b.score - a.score)
    .slice(0, BRIEF_MAX_TASKS)
    .map((x) => x.task)
}
