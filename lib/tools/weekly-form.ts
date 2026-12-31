// write_weekly_report 의 양식 칸(items · next_plan · remarks · week · room · task) → 시트와 같은 입력. MCP 실행과 앱 AI 확인 카드가 같이 쓴다.
import { WeeklyFormSchema } from "@/lib/schemas/weekly-report"
import { weekArg, type WeeklySaveInput } from "@/lib/weekly-report-submit"

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const FORM_KEYS = ["items", "next_plan", "remarks", "week", "room", "task"] as const

/** 양식 칸이 하나도 없으면 null — 예전 방식(markdown · draft · submit · report)이다 */
export async function weeklyToolInput(args: Record<string, unknown>, userId: string): Promise<{ input: WeeklySaveInput } | { error: string } | null> {
  const given = FORM_KEYS.filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== "")
  if (given.length === 0) return null
  if (!Array.isArray(args.items)) return { error: `${given.join(" · ")} 은 items(금주 업무)와 함께 줍니다. 본문만 고치려면 markdown 만 주세요.` }
  if (str(args.report) || args.markdown !== undefined || args.draft === true) return { error: "양식(items)과 markdown · draft · report 는 따로 부릅니다. 지난 보고서는 week 로 고릅니다." }
  const week = weekArg(str(args.week))
  if (!week) return { error: "week 는 this · last · 2026-W53 · YYYY-MM-DD 중 하나입니다." }
  const parsed = WeeklyFormSchema.safeParse({
    items: args.items.map((v) => ({ name: str(obj(v).name), status: obj(v).status, note: str(obj(v).note) })),
    next: (Array.isArray(args.next_plan) ? args.next_plan : []).map((v) => ({ name: str(obj(v).name), schedule: str(obj(v).schedule), note: str(obj(v).note) })),
    remarks: str(args.remarks),
  })
  if (!parsed.success) {
    const i = parsed.error.issues[0]
    return { error: `${i.message}${i.path.length ? ` (${i.path.join(".")})` : ""}` }
  }
  let taskId: string | null = null
  if (str(args.task)) {
    const { findTask } = await import("@/lib/omnis-mcp")
    const t = await findTask(str(args.task), { viewer: userId })
    if ("error" in t) return { error: t.error }
    taskId = t.id
  }
  const roomId = taskId ? null : str(args.room) || null
  return { input: { week: week.isoWeek, form: parsed.data, roomId, taskId, submit: args.submit === true || !!roomId || !!taskId } }
}
