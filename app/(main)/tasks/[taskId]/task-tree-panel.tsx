"use client"

// 업무 위계 — 하위 업무 목록 · 하위 업무 만들기 · 상위 업무 옮기기.
// 고를 수 있는 상위 업무는 GET /api/tasks 가 주는 것뿐이다(인턴은 서버가 범위로 거른다). 고리는 서버가 막는다.
import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { apiUrl } from "@/lib/base-path"
import { TASK_STATUS_LABELS, TASK_STATUS_COLORS } from "@/lib/constants"

interface Child {
  id: string
  name: string
  status: string
  assignees: string[]
}

interface Candidate {
  id: string
  name: string
  slug: string
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null
  return body?.error ?? fallback
}

export function TaskTreePanel({
  taskId,
  currentUserId,
  parentId,
  subtasks,
}: {
  taskId: string
  currentUserId: string
  /** 보이는 상위 업무 id — 인턴에게 범위 밖 상위는 null 로 온다 */
  parentId: string | null
  subtasks: Child[]
}) {
  const router = useRouter()
  const [name, setName] = useState("")
  const [creating, setCreating] = useState(false)
  const [moving, setMoving] = useState(false)
  const [query, setQuery] = useState("")
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [pending, setPending] = useState(false)

  async function createSubtask() {
    const n = name.trim()
    if (!n || creating) return
    setCreating(true)
    try {
      const res = await fetch(apiUrl("/api/tasks"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: n, parentTaskId: taskId, ownerIds: [currentUserId] }),
      })
      if (!res.ok) throw new Error(await errorOf(res, "만들지 못했습니다"))
      setName("")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "만들지 못했습니다")
    } finally {
      setCreating(false)
    }
  }

  async function openMove() {
    setMoving(true)
    if (candidates) return
    const res = await fetch(apiUrl("/api/tasks"))
    const rows = res.ok ? ((await res.json()) as Candidate[]) : []
    setCandidates(rows.filter((t) => t.id !== taskId).map((t) => ({ id: t.id, name: t.name, slug: t.slug })))
  }

  async function moveTo(nextParentId: string | null) {
    if (pending) return
    setPending(true)
    try {
      const res = await fetch(apiUrl(`/api/tasks/${taskId}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentTaskId: nextParentId }),
      })
      if (!res.ok) throw new Error(await errorOf(res, "옮기지 못했습니다"))
      setMoving(false)
      setQuery("")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "옮기지 못했습니다")
    } finally {
      setPending(false)
    }
  }

  const q = query.trim().toLowerCase()
  const matches = (candidates ?? [])
    .filter((c) => c.id !== parentId && (!q || c.name.toLowerCase().includes(q) || c.slug.includes(q)))
    .slice(0, 8)

  return (
    <section className="glass flex flex-col gap-3 rounded-2xl p-4" data-task-tree>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">하위 업무</h3>
        {!moving && (
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void openMove()}>
            상위 업무 옮기기
          </Button>
        )}
      </div>

      {moving && (
        <div className="flex flex-col gap-2" data-task-move>
          <div className="flex items-center gap-2">
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="상위 업무 이름"
              className="h-8 text-sm"
              aria-label="상위 업무 찾기"
            />
            {parentId && (
              <Button size="sm" variant="outline" className="h-8 shrink-0 text-xs" disabled={pending} onClick={() => void moveTo(null)}>
                맨 위로
              </Button>
            )}
            <Button size="sm" variant="ghost" className="h-8 shrink-0 text-xs" onClick={() => setMoving(false)}>
              닫기
            </Button>
          </div>
          {candidates === null ? null : matches.length === 0 ? (
            <p className="text-xs text-muted-foreground">맞는 업무가 없습니다</p>
          ) : (
            <ul className="flex flex-col">
              {matches.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => void moveTo(c.id)}
                    className="touch-target w-full truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted/50"
                  >
                    {c.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {subtasks.length > 0 && (
        <ul className="flex flex-col gap-1">
          {subtasks.map((c) => (
            <li key={c.id}>
              <Link
                href={`/tasks/${c.id}`}
                className="touch-target flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/50"
              >
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {c.assignees.length > 0 && (
                  <span className="shrink-0 text-xs text-muted-foreground">{c.assignees.join(", ")}</span>
                )}
                <span className={`glass-pill shrink-0 rounded-full px-2.5 py-0.5 text-[12px] ${TASK_STATUS_COLORS[c.status] ?? ""}`}>
                  {TASK_STATUS_LABELS[c.status] ?? c.status}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void createSubtask()
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="하위 업무 이름"
          className="h-8 text-sm"
          aria-label="하위 업무 이름"
          disabled={creating}
        />
        <Button type="submit" size="sm" className="h-8 shrink-0" disabled={creating || !name.trim()}>
          추가
        </Button>
      </form>
    </section>
  )
}
