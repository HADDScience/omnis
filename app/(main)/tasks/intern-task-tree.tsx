// 인턴 업무 화면 — 자기 업무(뿌리)와 그 하위를 나무로. 회사 전체 목록 · 프로젝트 이름은 읽지 않는다.
import Link from "next/link"
import { prisma } from "@/lib/db"
import { TASK_STATUS_LABELS, TASK_STATUS_COLORS } from "@/lib/constants"

interface Node {
  id: string
  name: string
  status: string
  parentTaskId: string | null
}

function Branch({ node, kids }: { node: Node; kids: Map<string, Node[]> }) {
  const children = kids.get(node.id) ?? []
  return (
    <li>
      <Link
        href={`/tasks/${node.id}`}
        className="touch-target flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/50"
      >
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        <span className={`glass-pill shrink-0 rounded-full px-2.5 py-0.5 text-[12px] ${TASK_STATUS_COLORS[node.status] ?? ""}`}>
          {TASK_STATUS_LABELS[node.status] ?? node.status}
        </span>
      </Link>
      {children.length > 0 && (
        <ul className="ml-4 flex flex-col gap-0.5 border-l pl-2">
          {children.map((c) => (
            <Branch key={c.id} node={c} kids={kids} />
          ))}
        </ul>
      )}
    </li>
  )
}

export async function InternTaskTree({ taskIds }: { taskIds: string[] }) {
  const rows: Node[] = taskIds.length
    ? await prisma.task.findMany({
        where: { id: { in: taskIds }, archived: false },
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true, status: true, parentTaskId: true },
      })
    : []
  const ids = new Set(rows.map((r) => r.id))
  const kids = new Map<string, Node[]>()
  const roots: Node[] = []
  for (const r of rows) {
    // 상위가 범위 밖(또는 보관)이면 여기서는 뿌리다
    if (r.parentTaskId && ids.has(r.parentTaskId)) {
      const list = kids.get(r.parentTaskId) ?? []
      list.push(r)
      kids.set(r.parentTaskId, list)
    } else roots.push(r)
  }

  return (
    <div className="mx-auto w-full max-w-3xl overflow-auto p-4" data-intern-tasks>
      {roots.length === 0 ? (
        <p className="glass rounded-2xl p-4 text-[13px] text-muted-foreground">맡은 업무가 없습니다</p>
      ) : (
        <ul className="glass flex flex-col gap-1 rounded-2xl p-4">
          {roots.map((r) => (
            <Branch key={r.id} node={r} kids={kids} />
          ))}
        </ul>
      )}
    </div>
  )
}
