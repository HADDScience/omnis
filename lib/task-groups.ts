// 업무 목록 · 보드에서 위계끼리 묶기 — 받은 업무와 상위 관계로 그릴 줄을 만드는 순수 함수. 시험: lib/task-groups.test.ts
//
//   줄은 둘이다. task 는 걸린 업무 한 건, head 는 여기 없는 상위의 이름뿐인 얇은 머리(건수에 세지 않는다).
//   머리는 바로 아래에 걸린 업무가 있는 상위만 단다 — 그 위 조상까지 줄줄이 달지 않는다.
//   상위 관계(parents)는 서버가 이 사람에게 보낸 업무로만 만든다. 거기 없는 상위는 이름도 머리도 없다(visibleParentIds).

export interface GroupTask {
  id: string
  /** 보이는 상위 업무 id. 볼 수 없는 상위는 서버가 null 로 보낸다 */
  parentId?: string | null
  status: string
  deadline: string | null
}

export interface GroupParent {
  id: string
  name: string
  parentId: string | null
}
export type GroupParents = ReadonlyMap<string, GroupParent>

interface RowBase {
  id: string
  depth: number
  /** 이 아래에 걸린 업무 수(손자까지) · 그중 지연 */
  below: number
  overdueBelow: number
  open: boolean
  /** 맨 위 묶음의 구획 — 묶음 안에서 가장 급한 상태 */
  section: string
}
export type GroupRow<T> = (RowBase & { kind: "task"; task: T }) | (RowBase & { kind: "head"; name: string })

const STATUS_RANK: Record<string, number> = { IN_PROGRESS: 0, REVIEW: 1, TODO: 2, DONE: 3 }
const rankOf = (status: string) => STATUS_RANK[status] ?? 9

/**
 * 브라우저로 보낼 상위 id — 받은 업무 안에 있는 상위만 남긴다.
 * 「참여자만」 · 보관 · 인턴 범위 밖 상위는 받은 업무에 없으니 id 도 나가지 않는다.
 */
export function visibleParentIds(rows: readonly { id: string; parentTaskId: string | null }[]): Map<string, string | null> {
  const ids = new Set(rows.map((r) => r.id))
  return new Map(rows.map((r) => [r.id, r.parentTaskId && ids.has(r.parentTaskId) ? r.parentTaskId : null]))
}

/** 위로 가는 상위 id — 가까운 것부터. 고리가 있어도 멈춘다 */
export function ancestorIds(id: string, parents: GroupParents): string[] {
  const out: string[] = []
  const seen = new Set([id])
  let p = parents.get(id)?.parentId
  while (p && !seen.has(p)) {
    seen.add(p)
    out.push(p)
    p = parents.get(p)?.parentId
  }
  return out
}

/** 마감이 지난 미완료 — 카드의 「D+n」 과 같은 기준(이 기기의 날짜) */
export function isOverdue(t: { status: string; deadline: string | null }, now: Date): boolean {
  if (t.status === "DONE" || !t.deadline) return false
  return new Date(t.deadline).getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
}

interface Node<T> {
  id: string
  task: T | null
  name: string
  children: Node<T>[]
  count: number
  overdue: number
  status: string
  /** 안 끝난 업무의 가장 이른 마감. 모두 끝났으면 그 안의 가장 이른 마감 */
  deadline: number
  /** 받은 순서에서 가장 앞자리 */
  first: number
}

function buildForest<T extends GroupTask>(tasks: readonly T[], parents: GroupParents, now: Date): Node<T>[] {
  const nodes = new Map<string, Node<T>>()
  const make = (id: string, task: T | null, name: string, first: number): Node<T> => ({
    id,
    task,
    name,
    children: [],
    count: task ? 1 : 0,
    overdue: task && isOverdue(task, now) ? 1 : 0,
    status: task?.status ?? "",
    deadline: task?.deadline ? new Date(task.deadline).getTime() : Infinity,
    first,
  })
  tasks.forEach((t, i) => nodes.set(t.id, make(t.id, t, "", i)))
  for (const t of tasks) {
    const p = t.parentId ? parents.get(t.parentId) : undefined
    if (p && !nodes.has(p.id)) nodes.set(p.id, make(p.id, null, p.name, Infinity))
  }

  // 가장 가까운 「그릴 상위」 밑에 단다. 상위 관계에 고리가 있으면 그 고리를 끊어 맨 위에 둔다 — 업무가 화면에서 빠지지 않게
  const attached = new Map<string, string>()
  const roots: Node<T>[] = []
  for (const n of nodes.values()) {
    const up = ancestorIds(n.id, parents).find((id) => nodes.has(id))
    let loops = false
    for (let p = up; p; p = attached.get(p)) if (p === n.id) loops = true
    if (!up || loops) {
      roots.push(n)
      continue
    }
    attached.set(n.id, up)
    nodes.get(up)!.children.push(n)
  }

  const sum = (n: Node<T>) => {
    for (const c of n.children) {
      sum(c)
      n.count += c.count
      n.overdue += c.overdue
      n.first = Math.min(n.first, c.first)
      const doneN = n.status === "DONE" || n.status === ""
      const doneC = c.status === "DONE"
      if (doneN === doneC) n.deadline = Math.min(n.deadline, c.deadline)
      else if (doneN) n.deadline = c.deadline
      if (n.status === "" || rankOf(c.status) < rankOf(n.status)) n.status = c.status
    }
  }
  roots.forEach(sum)
  return roots
}

/**
 * 그릴 줄 — 펼친 것만 차례로.
 *   order "urgent"   상태(진행 중 → 리뷰 → 할 일 → 완료) → 마감 가까운 순. 묶음은 그 안에서 가장 급한 값으로 선다
 *   order "received" 받은 순서. 묶음은 그 안의 가장 앞 업무 자리에 선다
 */
export function groupRows<T extends GroupTask>(
  tasks: readonly T[],
  parents: GroupParents,
  opts: { order: "urgent" | "received"; isOpen: (id: string, kind: "task" | "head") => boolean; now: Date },
): GroupRow<T>[] {
  const compare = (a: Node<T>, b: Node<T>) => {
    if (opts.order === "urgent") {
      const byStatus = rankOf(a.status) - rankOf(b.status)
      if (byStatus !== 0) return byStatus
      if (a.deadline !== b.deadline) return a.deadline - b.deadline
    }
    return a.first - b.first
  }
  const rows: GroupRow<T>[] = []
  const walk = (list: Node<T>[], depth: number, section: string | null) => {
    for (const n of [...list].sort(compare)) {
      const open = n.children.length > 0 && opts.isOpen(n.id, n.task ? "task" : "head")
      const base = {
        id: n.id,
        depth,
        below: n.count - (n.task ? 1 : 0),
        overdueBelow: n.overdue - (n.task && isOverdue(n.task, opts.now) ? 1 : 0),
        open,
        section: section ?? n.status,
      }
      rows.push(n.task ? { ...base, kind: "task", task: n.task } : { ...base, kind: "head", name: n.name })
      if (open) walk(n.children, depth + 1, base.section)
    }
  }
  walk(buildForest(tasks, parents, opts.now), 0, null)
  return rows
}

/** 구획마다 든 업무 수 — 접힌 하위까지. 그 구획의 줄 수 + 접힌 「하위 업무 n」 과 맞는다 */
export function sectionCounts(rows: readonly GroupRow<unknown>[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of rows) {
    if (r.depth === 0) out.set(r.section, (out.get(r.section) ?? 0) + r.below + (r.kind === "task" ? 1 : 0))
  }
  return out
}

/** 아직 그리지 않은 줄 가운데 업무 수 — 「n건 더 보기」. 머리는 세지 않는다 */
export const restTasks = (rows: readonly GroupRow<unknown>[], shown: number) => rows.slice(shown).filter((r) => r.kind === "task").length
