// 업무 탭의 보는 범위(내 업무 · 회사 · 구성원)와 필터 — 주소(?scope= · ?assignee= · ?filter=)를 읽고 쓰는 순수 함수.
// 화면: app/(main)/tasks/tasks-body.tsx · tasks-scope-picker.tsx. 시험: lib/tasks-view.test.ts
//
// 주소 규칙
//   (없음)              내 업무 — 내가 담당이거나 지시한 업무(2026-12-28 정우창). 둘 다인 업무도 한 번만
//   ?scope=company      회사 — 받은 업무 전체(인턴은 서버가 범위만 보낸다)
//   ?assignee=<id>      그 구성원이 담당인 업무
//   ?filter=<key>       위 범위 안에서 한 번 더 거른다. 담당 미배정은 범위와 상관없이 회사 전체에서 본다

export type TasksScope = { kind: "mine" } | { kind: "company" } | { kind: "member"; id: string }

interface Params {
  get(key: string): string | null
}

export function parseTasksScope(sp: Params): TasksScope {
  const assignee = sp.get("assignee")
  if (assignee) return { kind: "member", id: assignee }
  if (sp.get("scope") === "company") return { kind: "company" }
  return { kind: "mine" }
}

/** 범위 · 필터를 주소로. 기본값(내 업무 · 필터 없음)은 적지 않는다 */
export function tasksHref(scope: TasksScope, filter: string | null): string {
  const q = new URLSearchParams()
  if (scope.kind === "company") q.set("scope", "company")
  if (scope.kind === "member") q.set("assignee", scope.id)
  if (filter) q.set("filter", filter)
  const s = q.toString()
  return s ? `/tasks?${s}` : "/tasks"
}

export interface ScopedTask {
  assigneeIds: string[]
  instructorId: string | null
  dueToday: boolean
  stalled: boolean
  unassigned: boolean
}

/**
 * 범위와 필터를 함께 건다. 모르는 구성원 ID 는 회사로 본다 — 빈 목록보다 덜 헷갈린다.
 * 「담당 미배정」 은 담당자가 없는 업무라 내 업무 · 구성원 범위와 겹치지 않는다 — 회사 전체에서 고른다.
 */
export function matchesTasksView(
  t: ScopedTask,
  scope: TasksScope,
  filter: string | null,
  currentUserId: string,
  knownMember: (id: string) => boolean
): boolean {
  if (filter !== "unassigned") {
    if (scope.kind === "mine" && currentUserId && !isMyTask(t, currentUserId)) return false
    if (scope.kind === "member" && knownMember(scope.id) && !t.assigneeIds.includes(scope.id)) return false
  }
  switch (filter) {
    case "i-assigned":
      return !currentUserId || t.instructorId === currentUserId
    case "i-own":
      return !currentUserId || t.assigneeIds.includes(currentUserId)
    case "due-today":
      return t.dueToday
    case "stalled":
      return t.stalled
    case "unassigned":
      return t.unassigned
    default:
      return true
  }
}

/** 「내 업무」 — 내가 담당이거나 지시한 업무. 업무 탭 · 캘린더 · 채팅 「내 업무」 폴더 · MCP list_tasks(mine) 가 같은 기준이다 */
export function isMyTask(t: { assigneeIds: string[]; instructorId: string | null }, userId: string): boolean {
  return t.assigneeIds.includes(userId) || t.instructorId === userId
}

/** 내가 지시했지만 담당은 아닌 업무 — 카드에 「지시」 표를 단다. 담당이기도 하면 담당 쪽으로 본다 */
export function instructedOnly(t: { assigneeIds: string[]; instructorId: string | null }, userId: string): boolean {
  return !!userId && t.instructorId === userId && !t.assigneeIds.includes(userId)
}

/** 업무에 담당으로 걸린 사람들 — 인턴의 「더보기」 는 받은 업무 안의 사람만 고른다(새 데이터를 받지 않는다) */
export function ownersOf(tasks: { owners?: { id: string; name: string }[] }[], exceptId?: string): { id: string; name: string }[] {
  const seen = new Map<string, string>()
  for (const t of tasks) for (const o of t.owners ?? []) if (o.id !== exceptId && !seen.has(o.id)) seen.set(o.id, o.name)
  return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "ko"))
}
