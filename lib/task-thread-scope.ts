// 상위 업무 스레드에 섞을 하위 업무 — 업무 상세 · 오른쪽 패널 「이 업무」 · 업무방(전체 화면 · 패널) · 글 API 가 같은 모음을 쓴다(2026-12-29).
//
// 규칙
//   - 뿌리(보고 있는 업무)는 부르는 쪽이 먼저 권한을 본다(canReadTaskId · 인턴 범위). 여기서는 그 아래만 모은다.
//   - 하위 업무는 lib/task-visibility.ts canSeeTask(공개이거나 참여자) + 인턴 범위 안일 때만 섞는다.
//   - 못 보는 하위 업무 아래로는 내려가지 않는다 — 손자가 공개여도 못 보는 업무를 거쳐 이어진 글은 섞지 않는다.
//   - 단계마다 부모 id 묶음으로 한 번에 묻는다(parentTaskId IN). 글은 모은 id 로 taskId IN 한 번.
//   - 안 읽은 수 · 푸시 · 검색 · AI 재구성은 각 업무 기준 그대로다 — 여기 모음은 보여 주기에만 쓴다.
//
// prisma 를 들이지 않는다 — 단위 시험이 DB 없이 돈다. DB 로 묻는 쪽은 lib/task-thread-scope-server.ts
import { canSeeTask, type TaskVisibility } from "@/lib/task-visibility"

export interface ThreadTaskRow {
  id: string
  name: string
  slug: string
  parentTaskId: string | null
  visibility: TaskVisibility
  instructorId: string
  assignees: { userId: string }[]
}

/** 하위 업무 글에 붙이는 표시 — 업무 이름, 누르면 그 업무로 */
export interface ThreadTaskRef {
  id: string
  name: string
  slug: string
}

/** 보는 사람. 인턴이면 범위 안 업무 id, 직원이면 null */
export interface ThreadViewer {
  userId: string
  internTaskIds: ReadonlySet<string> | null
}

export interface ThreadTaskScope {
  /** 뿌리 + 섞을 하위 업무. 뿌리가 맨 앞 */
  ids: string[]
  /** 하위 업무만(뿌리 빼고) — 글 표시에 쓴다 */
  children: Map<string, ThreadTaskRef>
}

/** 위계에 고리가 남아 있어도 끝나게 — lib/task-tree.ts 와 같은 깊이 */
const MAX_DEPTH = 64

const canSeeChild = (row: ThreadTaskRow, viewer: ThreadViewer) =>
  canSeeTask(row, viewer.userId) && (!viewer.internTaskIds || viewer.internTaskIds.has(row.id))

/**
 * 뿌리 아래에서 보는 사람이 읽을 수 있는 하위 업무를 모은다. viewer 가 null 이면(뿌리를 못 봄) 빈 모음.
 * children(parentIds) 는 그 부모들의 바로 아래 업무를 한 번에 돌려준다.
 */
export async function collectThreadTasks(
  rootId: string,
  viewer: ThreadViewer | null,
  children: (parentIds: string[]) => Promise<ThreadTaskRow[]>,
): Promise<ThreadTaskScope> {
  if (!viewer) return { ids: [], children: new Map() }
  const seen = new Set<string>([rootId])
  const kept = new Map<string, ThreadTaskRef>()
  let frontier = [rootId]
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const rows = await children(frontier)
    const next: string[] = []
    for (const r of rows) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      if (!canSeeChild(r, viewer)) continue
      kept.set(r.id, { id: r.id, name: r.name, slug: r.slug })
      next.push(r.id)
    }
    frontier = next
  }
  return { ids: [rootId, ...kept.keys()], children: kept }
}

/** 글 질의 조건 — 하위가 없으면 지금과 같은 taskId 하나 */
export function threadTaskWhere(ids: readonly string[]) {
  return ids.length <= 1 ? { taskId: ids[0] } : { taskId: { in: [...ids] } }
}

/** 하위 업무 글에만 thread 를 붙인다. 뿌리 글 · 업무 없는 글은 null */
export function tagThreadMessages<T extends { taskId: string | null }>(messages: T[], children: ReadonlyMap<string, ThreadTaskRef>) {
  return messages.map((m) => ({ ...m, thread: (m.taskId && children.get(m.taskId)) || null }))
}
