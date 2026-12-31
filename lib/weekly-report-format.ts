// 주간보고 양식 → 채팅 글 본문 · 카드. 순수 함수만 — 시트의 미리보기와 서버 저장이 같은 것을 쓴다. prisma 를 들이지 않는다.
//
// WeeklyReport.content
//   form   사람이 시트(또는 write_weekly_report)로 쓴 양식. 마지막으로 낸 내용
//   posts  이 보고서를 올린 글들. 글마다 그때 낸 양식을 따로 둔다 — 다른 방에 고쳐 낸 내용이 예전 방의 카드로 새지 않게
//   markdown · draft · completed · inProgress · notes  예전부터 있던 칸. 양식을 내도 markdown · draft 는 지우지 않는다
import { WeeklyFormSchema, WEEKLY_STATUS_LABEL, type WeeklyForm, type WeeklyStatus } from "@/lib/schemas/weekly-report"
import { weekFromIso, weekLabel, type ReportWeek } from "@/lib/weekly-report-week"

export interface WeeklyPost {
  messageId: string
  roomId: string
  taskId: string | null
  form: WeeklyForm
}

/** 채팅 카드 · 보고서 화면이 그리는 모양 — 업무 id 는 싣지 않는다 */
export interface WeeklyCard {
  reportId: string
  isoWeek: string
  /** "12.28(월)~1.1(금)" */
  weekLabel: string
  /** 이 글을 올린 자리 — 쓴 사람이 「고치기」 로 같은 자리의 시트를 연다 */
  roomId: string
  taskId: string | null
  items: { name: string; status: WeeklyStatus; note: string }[]
  next: { name: string; schedule: string; note: string }[]
  remarks: string
}

const SOURCE_PREFIX = "weekly-report:"
/** 주간보고 글의 ChatMessage.sourceId — 글마다 하나(유일 칸이라 글 id 를 붙인다) */
export const weeklySourceId = (reportId: string, messageId: string) => `${SOURCE_PREFIX}${reportId}:${messageId}`
export const isWeeklyMessage = (m: { sourceId?: string | null }) => !!m.sourceId?.startsWith(SOURCE_PREFIX)
export const reportIdOfSource = (sourceId: string | null | undefined): string | null =>
  sourceId?.startsWith(SOURCE_PREFIX) ? (sourceId.slice(SOURCE_PREFIX.length).split(":")[0] || null) : null

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

export function weeklyFormOf(content: unknown): WeeklyForm | null {
  const r = WeeklyFormSchema.safeParse(obj(content).form)
  return r.success ? r.data : null
}

export function weeklyPostsOf(content: unknown): WeeklyPost[] {
  const posts = obj(content).posts
  return (Array.isArray(posts) ? posts : []).flatMap((p) => {
    const o = obj(p)
    const form = WeeklyFormSchema.safeParse(o.form)
    if (typeof o.messageId !== "string" || typeof o.roomId !== "string" || !form.success) return []
    return [{ messageId: o.messageId, roomId: o.roomId, taskId: typeof o.taskId === "string" ? o.taskId : null, form: form.data }]
  })
}

export function weeklyCardOf(report: { id: string; isoWeek: string }, post: Pick<WeeklyPost, "roomId" | "taskId" | "form">): WeeklyCard {
  const week = weekFromIso(report.isoWeek)
  return {
    reportId: report.id,
    isoWeek: report.isoWeek,
    weekLabel: week ? weekLabel(week) : report.isoWeek,
    roomId: post.roomId,
    taskId: post.taskId,
    items: post.form.items.map(({ name, status, note }) => ({ name, status, note })),
    next: post.form.next.map(({ name, schedule, note }) => ({ name, schedule, note })),
    remarks: post.form.remarks,
  }
}

const noteLines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.replace(/^\s*[-·•]\s*/, "").trim())
    .filter(Boolean)

/** 금주 · 차주 · 특이사항 — 머리말 없는 본문. 색인 · MCP 도 이것을 읽는다 */
export function weeklyFormText(form: WeeklyForm): string {
  const out = ["금주 업무\n" + form.items.map((t, i) => [`${i + 1}. ${t.name} (${WEEKLY_STATUS_LABEL[t.status]})`, ...noteLines(t.note).map((l) => `   - ${l}`)].join("\n")).join("\n")]
  if (form.next.length) out.push("차주 계획\n" + form.next.map((t, i) => `${i + 1}. ${[t.name, t.schedule, noteLines(t.note).join(", ")].filter(Boolean).join(" · ")}`).join("\n"))
  if (form.remarks) out.push(`특이사항 · 건의사항\n${form.remarks}`)
  return out.join("\n\n")
}

/** 채팅 글 본문 — 채팅은 마크다운을 그리지 않고 #이름 은 업무 언급으로 읽으므로 # 을 전각으로 바꾼다 */
export function formatWeeklyReport(form: WeeklyForm, week: Pick<ReportWeek, "start" | "friday">): string {
  return `${weeklyPushText(week)}\n\n${weeklyFormText(form)}`.replaceAll("#", "＃")
}

/** 알림 · 푸시 한 줄 */
export const weeklyPushText = (week: Pick<ReportWeek, "start" | "friday">) => `[주간보고] ${weekLabel(week)}`

/** 주간보고를 쓰라는 업무인가 — 이름에 「주간」 과 「보고」 가 함께 있다. 반복 업무의 회차도 이름을 물려받는다 */
export const isWeeklyReportTask = (name: string) => name.includes("주간") && name.includes("보고")
