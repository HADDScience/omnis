// 주간보고 시트의 임시저장 — 쓰다가 닫아도 내용이 남게 브라우저 localStorage 에 사람 · 주 단위로 둔다.
// 채팅 입력칸 임시저장(lib/chat-draft.ts)과 앞붙이가 달라 방 목록의 「임시저장:」 표시에 섞이지 않는다. 제출하면 지우고, 로그아웃 때 모두 지운다.
// 저장소를 못 쓰면 조용히 아무것도 하지 않는다 — 시트는 그대로 돈다.
import { WEEKLY_STATUSES, type WeeklyStatus } from "@/lib/schemas/weekly-report"

const PREFIX = "omnis.weekly.draft."
const TTL_MS = 21 * 24 * 60 * 60 * 1000

export interface WeeklyRow {
  key: string
  taskId: string | null
  name: string
  status: WeeklyStatus | null
  note: string
  /** 이번 보고에 넣을까 — 뺀 줄도 남겨 두어 다시 넣을 수 있다 */
  on: boolean
  membersOnly: boolean
}
export interface WeeklyPlanRow {
  key: string
  taskId: string | null
  name: string
  schedule: string
  note: string
}
export interface WeeklyFile {
  id: string
  name: string
  photo: boolean
}
export interface WeeklyDraft {
  rows: WeeklyRow[]
  /** null — 아직 ③ 에 오지 않아 끝나지 않은 업무로 채우기 전 */
  plans: WeeklyPlanRow[] | null
  remarks: string
  files: WeeklyFile[]
  /** 첨부를 올린 자리 — 다른 방에서 열면 첨부는 이어받지 않는다(1:1 첨부가 전사방 글에 붙지 않게) */
  place: string
  done: number[]
}

const keyOf = (userId: string, isoWeek: string) => `${PREFIX}${userId}.${isoWeek}`

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown) => (typeof v === "string" ? v : "")
const idOf = (v: unknown) => (typeof v === "string" && v ? v : null)
const arr = (v: unknown) => (Array.isArray(v) ? v : [])

/** 저장된 값을 읽는다 — 모양이 틀렸거나 오래됐거나, 그 뒤에 다른 기기에서 보고서를 고쳤으면(savedAt) null */
export function parseWeeklyDraft(raw: string | null, now: number, savedAt: string | null = null): WeeklyDraft | null {
  if (!raw) return null
  try {
    const v = obj(JSON.parse(raw))
    const at = typeof v.at === "number" ? v.at : 0
    if (now - at > TTL_MS || !Array.isArray(v.rows)) return null
    if (savedAt && Date.parse(savedAt) > at) return null
    return {
      rows: v.rows.map((r, i) => {
        const o = obj(r)
        return {
          key: str(o.key) || `d${i}`, taskId: idOf(o.taskId), name: str(o.name), note: str(o.note), on: o.on !== false, membersOnly: o.membersOnly === true,
          status: (WEEKLY_STATUSES as readonly unknown[]).includes(o.status) ? (o.status as WeeklyStatus) : null,
        }
      }),
      plans: Array.isArray(v.plans)
        ? v.plans.map((r, i) => ({ key: str(obj(r).key) || `p${i}`, taskId: idOf(obj(r).taskId), name: str(obj(r).name), schedule: str(obj(r).schedule), note: str(obj(r).note) }))
        : null,
      remarks: str(v.remarks),
      files: arr(v.files).flatMap((f) => (str(obj(f).id) ? [{ id: str(obj(f).id), name: str(obj(f).name), photo: obj(f).photo === true }] : [])),
      place: str(v.place),
      done: arr(v.done).filter((n): n is number => typeof n === "number"),
    }
  } catch {
    return null
  }
}

export function readWeeklyDraft(userId: string, isoWeek: string, savedAt: string | null): WeeklyDraft | null {
  try {
    return parseWeeklyDraft(window.localStorage.getItem(keyOf(userId, isoWeek)), Date.now(), savedAt)
  } catch {
    return null
  }
}

export function writeWeeklyDraft(userId: string, isoWeek: string, draft: WeeklyDraft): void {
  try {
    window.localStorage.setItem(keyOf(userId, isoWeek), JSON.stringify({ ...draft, at: Date.now() }))
  } catch {
    // 저장소가 꽉 찼거나 막혔다
  }
}

export function clearWeeklyDraft(userId: string, isoWeek: string): void {
  try {
    window.localStorage.removeItem(keyOf(userId, isoWeek))
  } catch {}
}

/** 로그아웃 — 이 기기의 주간보고 임시저장을 모두 지운다(lib/chat-cache.ts clearChatCache) */
export function clearAllWeeklyDrafts(): void {
  try {
    const s = window.localStorage
    for (const k of Array.from({ length: s.length }, (_, i) => s.key(i))) if (k?.startsWith(PREFIX)) s.removeItem(k)
  } catch {}
}
