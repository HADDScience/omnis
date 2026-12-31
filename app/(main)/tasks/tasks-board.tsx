"use client"

import { InstructedChip } from "@/components/tasks/instructed-chip"
import { UNASSIGNED_LABEL } from "@/lib/task-unassigned"
import { useEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core"
import { useDraggable, useDroppable } from "@dnd-kit/core"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Badge } from "@/components/ui/badge"
import { toast } from "sonner"
import { apiUrl } from "@/lib/base-path"
import { QuickAssignChip } from "@/components/tasks/list-quick-assign"
import { AssigneeStack } from "@/components/tasks/assignee-stack"
import { StartWithOmnisIcon } from "@/components/tasks/start-with-omnis"
import { useProgressiveCount } from "@/hooks/use-progressive-count"
import { CompletedAt } from "@/components/tasks/completed-at"
import { TreeHead, TreeIndent, TreeToggle } from "@/components/tasks/task-tree-row"
import { useTaskTreeOpen } from "@/components/tasks/use-task-tree-open"
import { ancestorIds, groupRows, restTasks, type GroupParents, type GroupRow } from "@/lib/task-groups"
import { addMove, applyMoves, pruneMoves, undoMoves, type BoardMoves } from "@/lib/board-moves"
import { MoveChildrenDialog, type MoveQuestion } from "@/components/tasks/move-children-dialog"
import { movesTo, type ChildrenAsk, type ChildrenMove } from "@/lib/task-children-move"

/** 열마다 처음 그리는 카드 수 · 내릴 때 더 그리는 수 — 폰 한 화면이 카드 8~9장이다 */
const COLUMN_FIRST = 30
const COLUMN_STEP = 40

const NO_PARENTS: GroupParents = new Map()
/** 다른 열에 있는 상위의 머리를 접은 기록 — 같은 상위라도 열마다 따로 접는다 */
const foldKey = (status: Status, id: string) => `${status}/${id}`

type Status = "TODO" | "IN_PROGRESS" | "REVIEW" | "DONE"

const COLUMNS: { key: Status; label: string; color: string }[] = [
  { key: "TODO", label: "할 일", color: "oklch(0.708 0 0)" },
  { key: "IN_PROGRESS", label: "진행 중", color: "var(--primary)" },
  { key: "REVIEW", label: "리뷰", color: "var(--color-warn)" },
  { key: "DONE", label: "완료", color: "var(--color-success)" },
]

export interface KanbanTask {
  id: string
  slug: string
  name: string
  status: Status
  ownerName: string | null
  /** 담당자 전체 — 겹친 아바타 · 담당 바꾸기 */
  owners?: { id: string; name: string }[]
  /** 미완료인데 담당자가 없다 — lib/task-unassigned.ts */
  unassigned?: boolean
  projectName: string | null
  /** 보이는 상위 업무 id — 같은 열 안에서 위계끼리 묶는다 */
  parentId?: string | null
  /** 범위 안 상위 업무 이름(A › B) — 인턴 화면만 채운다 */
  parentPath?: string | null
  /** 1-hop project.product (CLAUDE.md 규칙 21) */
  productName: string | null
  productColor: string | null
  deadline: string | null
  /** 완료로 바꾼 시각(ISO) */
  completedAt?: string | null
  /** 내가 지시했지만 담당은 아니다 — 「지시」 표 */
  instructedByMe?: boolean
}

const PROJECT_COLOR_PALETTE = [
  "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300",
  "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300",
  "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300",
  "border-purple-300 bg-purple-50 text-purple-700 dark:border-purple-500/30 dark:bg-purple-500/10 dark:text-purple-300",
  "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300",
  "border-cyan-300 bg-cyan-50 text-cyan-800 dark:border-cyan-500/30 dark:bg-cyan-500/10 dark:text-cyan-300",
  "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-300",
  "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-500/30 dark:bg-teal-500/10 dark:text-teal-300",
]

function projectColorClass(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash)
  return PROJECT_COLOR_PALETTE[Math.abs(hash) % PROJECT_COLOR_PALETTE.length]
}

function formatDeadline(deadline: string, isDone: boolean) {
  const target = new Date(deadline)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate())
  const diffDays = Math.round((targetDay.getTime() - today.getTime()) / 86400000)

  if (!isDone && diffDays < 0) {
    return {
      text: `D+${Math.abs(diffDays)}`,
      className: "text-destructive font-medium",
      overdue: true,
    }
  }
  if (diffDays === 0) {
    return { text: "오늘", className: "text-orange-500 font-semibold", overdue: false }
  }
  if (diffDays <= 7) {
    return { text: `D-${diffDays}`, className: "text-foreground font-medium", overdue: false }
  }
  return {
    text: target.toLocaleDateString("ko-KR", { month: "short", day: "numeric" }),
    className: "text-muted-foreground",
    overdue: false,
  }
}

type Person = { id: string; name: string }
type AssignFn = (task: { id: string; owners?: Person[] }, people: Person[]) => void

/**
 * 카드 안 단추(담당 지정 · Omnis 와 시작)와 그 단추가 띄운 창은 끌기를 시작하지 않는다.
 * 창(팝오버 · 바텀시트 · 확인)은 포털로 그려져도 React 이벤트는 이 카드까지 올라온다 — 카드 DOM 밖에서 왔거나
 * 단추 칸([data-no-drag]) 안에서 온 누름은 끌기 센서에 넘기지 않는다.
 */
function dragOnlyFromCard(listeners: ReturnType<typeof useDraggable>["listeners"]): Record<string, (e: SyntheticEvent) => void> | undefined {
  if (!listeners) return listeners
  const out: Record<string, (e: SyntheticEvent) => void> = {}
  for (const [name, fn] of Object.entries(listeners)) {
    out[name] = (e) => {
      const target = e.target as Element | null
      const card = e.currentTarget as Element
      if (!target || !card.contains(target) || target.closest("[data-no-drag]")) return
      ;(fn as (e: SyntheticEvent) => void)(e)
    }
  }
  return out
}

function TaskCard({ task, members, onAssign, footer }: { task: KanbanTask; members?: Person[]; onAssign?: AssignFn; footer?: ReactNode }) {
  // 끌리는 모양은 DragOverlay 가 그린다. 원본까지 transform 으로 옮기면 overflow-auto 컬럼 안에서
  // 스크롤 영역이 늘었다 줄며 자동 스크롤이 튀었다 — 원본은 제자리에 흐리게만 남긴다.
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: task.id,
    data: { status: task.status },
  })

  const deadlineInfo = task.deadline ? formatDeadline(task.deadline, task.status === "DONE") : null
  const overdue = deadlineInfo?.overdue ?? false

  return (
    <div
      ref={setNodeRef}
      {...dragOnlyFromCard(listeners)}
      {...attributes}
      className={[
        "relative cursor-grab select-none rounded-md border bg-card p-2.5 transition-shadow [-webkit-touch-callout:none]",
        isDragging ? "opacity-40 shadow-lg" : "hover:border-border-strong",
        overdue ? "ring-1 ring-destructive/30" : "",
      ].join(" ")}
    >
      {overdue && (
        <Badge
          variant="destructive"
          className="absolute right-2 top-2 h-4 px-1.5 text-[9px] leading-none"
        >
          지연
        </Badge>
      )}
      <Link
        href={`/tasks/${task.id}`}
        onClick={(e) => e.stopPropagation()}
        className={[
          "block text-[12.5px] font-medium leading-snug text-foreground",
          overdue ? "pr-10" : "",
        ].join(" ")}
      >
        {task.name}
      </Link>
      <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
        <span className="truncate">#{task.slug}</span>
        {task.instructedByMe && <InstructedChip />}
      </div>
      <CompletedAt status={task.status} at={task.completedAt} className="mt-1 text-[10px]" />
      {task.parentPath && (
        <div data-task-path className="mt-0.5 truncate text-[10.5px] text-muted-foreground" title={task.parentPath}>
          {task.parentPath} ›
        </div>
      )}
      <div className="mt-2 flex items-center gap-1.5">
        {/* 담당 단추 — 비었으면 「담당 지정」, 있으면 겹친 아바타. 눌러 여러 명을 넣고 뺀다(끌기와 겹치지 않게 data-no-drag) */}
        {members && onAssign ? (
          <span data-no-drag className="contents">
            <QuickAssignChip taskId={task.id} taskName={task.name} members={members} current={task.owners ?? []} onAssign={(p) => onAssign(task, p)} />
          </span>
        ) : task.unassigned ? (
          <Badge variant="outline" className="h-5 shrink-0 border-destructive/40 px-1.5 text-[10px] text-destructive">
            {UNASSIGNED_LABEL}
          </Badge>
        ) : task.owners && task.owners.length > 0 ? (
          <AssigneeStack people={task.owners} size="xs" />
        ) : task.ownerName ? (
          <Avatar className="h-5 w-5 shrink-0">
            <AvatarFallback className="text-[9px]">{task.ownerName.charAt(0)}</AvatarFallback>
          </Avatar>
        ) : null}
        {(task.productName || task.projectName) && (
          <span
            className={[
              // max-w-[160px] + truncate 는 화면 폭과 무관하게 프로젝트명을 잘랐다 —
              // 실측에서 12건 전부, 최대 110px 이 잘려 있었다. 폭은 카드에 맡기고 두 줄까지 편다.
              "line-clamp-2 max-w-full rounded-full border px-1.5 py-0.5 text-[9px] font-medium leading-tight",
              projectColorClass(task.productName ?? task.projectName ?? ""),
            ].join(" ")}
            title={[task.productName, task.projectName].filter(Boolean).join(" / ")}
          >
            {task.productName ? `${task.productName} / ` : ""}{task.projectName ?? "-"}
          </span>
        )}
        {deadlineInfo && (
          <span className={["ml-auto shrink-0 font-mono text-[10px]", deadlineInfo.className].join(" ")}>
            {deadlineInfo.text}
          </span>
        )}
        {/* 폰은 44px 를 그대로 누르게 하되 카드가 길어지지 않게 안쪽 여백만큼 겹친다 */}
        <span data-no-drag className={["-my-[10px] -mr-2 shrink-0 md:my-0 md:mr-0", deadlineInfo ? "" : "ml-auto"].join(" ")}>
          <StartWithOmnisIcon taskId={task.id} taskName={task.name} />
        </span>
      </div>
      {footer && <div className="mt-2">{footer}</div>}
    </div>
  )
}

function KanbanColumn({
  status,
  label,
  color,
  tasks,
  rows,
  tree,
  inBoard,
  active,
  members,
  onAssign,
}: {
  status: Status
  label: string
  color: string
  tasks: KanbanTask[]
  /** 이 열에 그릴 줄 — 카드와, 상위가 이 열에 없는 묶음의 머리 */
  rows: GroupRow<KanbanTask>[]
  tree: ReturnType<typeof useTaskTreeOpen>
  /** 어느 열에든 있는 업무 — 상위가 필터에 걸리지 않은 머리는 접지 않는다 */
  inBoard: ReadonlySet<string>
  members?: Person[]
  onAssign?: AssignFn
  /** 좁은 화면에서는 탭으로 고른 컬럼 하나만 보인다 */
  active: boolean
}) {
  const { isOver, setNodeRef } = useDroppable({ id: status, data: { status } })
  // 숨은 열(폰은 탭 하나만 보인다)까지 전부 그리면 뒤로 가기마다 수백 장을 새로 만든다 — 앞부분만 그리고 내릴 때 잇는다
  const { count: shown, more, observe, showAll } = useProgressiveCount(rows.length, COLUMN_FIRST, COLUMN_STEP)
  return (
    <div
      ref={setNodeRef}
      className={[
        "w-full min-w-0 flex-col rounded-lg border bg-muted/30 p-2.5 transition-colors md:flex",
        active ? "flex" : "hidden",
        isOver ? "border-primary bg-primary/5" : "",
      ].join(" ")}
    >
      {/* 열 머리는 화면을 내려도 제목줄 밑에 붙어 있다 — 카드가 그 밑으로 지나간다 */}
      <div
        data-status-head
        className="sticky top-[var(--tasks-top,0px)] z-10 -mx-2.5 -mt-2.5 mb-2 hidden items-center gap-1.5 rounded-t-lg bg-background/80 px-3.5 pt-2.5 pb-2 backdrop-blur-md md:flex"
      >
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
        <span className="text-[11.5px] font-semibold">{label}</span>
        <span className="ml-auto font-mono text-[10px] text-muted-foreground">
          {tasks.length}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {rows.slice(0, shown).map((r) => (
          <TreeIndent key={r.id} depth={r.depth} step="board">
            {r.kind === "task" ? (
              <TaskCard
                task={r.task}
                members={members}
                onAssign={onAssign}
                footer={
                  r.below > 0 ? (
                    <TreeToggle id={r.id} name={r.task.name} below={r.below} overdue={r.overdueBelow} open={r.open} onToggle={() => tree.toggleOpen(r.id)} />
                  ) : undefined
                }
              />
            ) : (
              <TreeHead
                id={r.id}
                name={r.name}
                below={r.below}
                overdue={r.overdueBelow}
                open={r.open}
                onToggle={inBoard.has(r.id) ? () => tree.toggleFolded(foldKey(status, r.id)) : undefined}
              />
            )}
          </TreeIndent>
        ))}
        {more && (
          <button
            ref={observe}
            type="button"
            onClick={showAll}
            className="shrink-0 rounded-md border border-dashed p-2.5 text-center text-[10.5px] text-muted-foreground hover:bg-muted/50"
          >
            {restTasks(rows, shown)}건 더 보기
          </button>
        )}
        {tasks.length === 0 && (
          <div className="rounded-md border border-dashed p-3 text-center text-[10.5px] text-muted-foreground">
            비어있음
          </div>
        )}
      </div>
    </div>
  )
}

/** 좁은 화면의 상태 탭. 카드를 꾹 눌러 끌어다 놓으면 그 상태로 옮겨진다. */
function StatusTab({
  status,
  label,
  color,
  count,
  active,
  onSelect,
}: {
  status: Status
  label: string
  color: string
  count: number
  active: boolean
  onSelect: () => void
}) {
  const { isOver, setNodeRef } = useDroppable({ id: `tab:${status}`, data: { status } })
  return (
    <button
      ref={setNodeRef}
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      className={[
        "flex min-w-0 flex-col items-center gap-0.5 rounded-md border px-1 py-1.5 transition-colors",
        active ? "border-primary/40 bg-primary/10" : "bg-muted/30",
        isOver ? "border-primary bg-primary/20" : "",
      ].join(" ")}
    >
      <span className="flex items-center gap-1">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="truncate text-[11.5px] font-semibold">{label}</span>
      </span>
      <span className="font-mono text-[10.5px] text-muted-foreground">{count}</span>
    </button>
  )
}

// 상태 탭은 폭이 좁아, 끌리는 카드 사각형으로 겹침을 재면 손가락 아래가 아닌 옆 탭에 떨어졌다 —
// 손가락(포인터)이 들어간 곳을 먼저 보고, 어디에도 없을 때만 사각형 겹침으로 고른다
const pointerFirst: CollisionDetection = (args) => {
  const hits = pointerWithin(args)
  return hits.length > 0 ? hits : rectIntersection(args)
}

interface TasksBoardProps {
  initialTasks: KanbanTask[]
  /** 묶음의 상위(lib/task-groups.ts) — 없으면 묶지 않는다 */
  parents?: GroupParents
  /** 받은 업무 전체의 위계 — 묶지 않는 보기에서도 어느 카드가 하위인지 안다 */
  lineage?: GroupParents
  /** 상위 업무를 옮길 때 하위 업무를 어떻게 할지(use-children-move.ts) */
  childrenMove?: ChildrenMove
  onChildrenMove?: (next: ChildrenMove) => Promise<boolean>
  /** 담당 미배정 카드의 「담당 지정」 후보 · 고른 뒤 할 일(낙관적 갱신은 부모가 한다). 없으면 「미배정」 표만 */
  members?: Person[]
  onAssign?: AssignFn
}

/** 답을 기다리는 물음 — 카드는 이미 새 칸에 있고, 닫으면 undo 가 되돌린다 */
interface PendingQuestion extends MoveQuestion {
  key: number
  to: Status
  ids: string[]
  undo: () => void
}

export function TasksBoard({ initialTasks, parents = NO_PARENTS, lineage = parents, childrenMove = "ask", onChildrenMove, members, onAssign }: TasksBoardProps) {
  // 옮긴 카드는 서버 목록과 따로 들고 있다가 서버가 같은 상태를 내리면 걷는다(lib/board-moves.ts).
  // 서버 목록을 통째로 상태에 복사해 두면, 받은 목록이 바뀔 때(필터 · 다른 저장 뒤 새로고침) 옮긴 카드가 옛 칸으로 돌아갔다
  const [moves, setMoves] = useState<BoardMoves<Status>>({})
  useEffect(() => setMoves((m) => pruneMoves(m, initialTasks)), [initialTasks])
  const latestMoves = useRef(moves)
  useEffect(() => {
    latestMoves.current = moves
  }, [moves])
  // 완료로 옮기면 완료 시각도 그 자리에서 — 서버 값(completionPatch)이 오면 그것으로 바뀐다
  const tasks = useMemo(
    () => applyMoves(initialTasks, moves, (t, status) => ({ ...t, status, completedAt: status === "DONE" ? (t.completedAt ?? new Date().toISOString()) : null })),
    [initialTasks, moves],
  )
  const [dragging, setDragging] = useState<KanbanTask | null>(null)
  const [activeStatus, setActiveStatus] = useState<Status>("TODO")
  // 물음은 하나씩 — 답을 기다리는 사이 다른 상위 업무를 또 옮겼으면 뒤에 선다. 닫히는 동안에는 마지막 물음을 그대로 그린다
  const [questions, setQuestions] = useState<PendingQuestion[]>([])
  const [lastQuestion, setLastQuestion] = useState<PendingQuestion | null>(null)
  const questionKey = useRef(0)
  const router = useRouter()
  // 터치는 꾹 눌러야 끌린다 — 바로 잡으면 목록을 넘기려던 손가락이 카드를 옮겼다
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  const byStatus = useMemo(() => {
    const map = new Map<Status, KanbanTask[]>()
    for (const col of COLUMNS) map.set(col.key, [])
    for (const t of tasks) {
      const list = map.get(t.status) ?? []
      list.push(t)
      map.set(t.status, list)
    }
    return map
  }, [tasks])

  const tree = useTaskTreeOpen()
  const inBoard = useMemo(() => new Set(tasks.map((t) => t.id)), [tasks])
  // 상위 카드의 하위는 접힌 채로 시작한다. 상위가 다른 열에 있으면 그 자리를 대신할 카드가 없으니 펼친 채로 시작한다
  const rowsByStatus = useMemo(() => {
    const open = new Set(tree.open)
    const folded = new Set(tree.folded)
    const now = new Date()
    return new Map(
      COLUMNS.map(({ key }) => [
        key,
        groupRows(byStatus.get(key) ?? [], parents, {
          order: "received",
          isOpen: (id, kind) => (kind === "task" ? open.has(id) : !inBoard.has(id) || !folded.has(foldKey(key, id))),
          now,
        }),
      ]),
    )
  }, [byStatus, parents, inBoard, tree.open, tree.folded])

  function onDragStart(e: DragStartEvent) {
    const t = tasks.find((x) => x.id === e.active.id)
    setDragging(t ?? null)
  }

  /** 받은 열 맨 앞으로 — 응답을 기다리지 않는다. 되돌리는 함수를 준다(그 사이 다시 옮긴 카드는 그 이동이 이긴다) */
  function place(ids: readonly string[], to: Status) {
    const before = latestMoves.current
    setMoves((m) => ids.reduce((next, id) => addMove(next, id, to), m))
    return () => setMoves((m) => undoMoves(m, ids, to, before))
  }

  function onDragEnd(e: DragEndEvent) {
    setDragging(null)
    const taskId = e.active.id as string
    const newStatus = e.over?.data.current?.status as Status | undefined
    if (!newStatus) return
    const task = tasks.find((t) => t.id === taskId)
    if (!task || task.status === newStatus) return

    // 늘 함께 옮기기로 골라 두었으면 보드에 있는 하위 카드도 같이 옮긴다. 상위 카드가 맨 앞에 오게 마지막에 놓는다
    const below = childrenMove === "with" ? tasks.filter((t) => movesTo(t.status, newStatus) && ancestorIds(t.id, lineage).includes(taskId)).map((t) => t.id) : []
    const undo = place([...below, taskId], newStatus)
    // 받은 열에서 접힌 묶음에 들어가면 놓은 카드가 보이지 않는다 — 그 열의 상위를 편다
    const up = ancestorIds(taskId, parents)
    const statusOf = new Map(tasks.map((t) => [t.id, t.status]))
    tree.reveal(
      up.filter((id) => statusOf.get(id) === newStatus),
      up.map((id) => foldKey(newStatus, id)),
    )
    void save(taskId, newStatus, childrenMove, below, undo)
  }

  /** 저장. 옮길 하위 업무가 있는데 아직 고르지 않았으면 서버는 바꾸지 않고 물음(ask)을 돌려준다 */
  async function save(taskId: string, to: Status, children: ChildrenMove, below: readonly string[], undo: () => void) {
    const res = await fetch(apiUrl(`/api/tasks/${taskId}`), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: to, children }),
    }).catch(() => null)
    if (!res?.ok) {
      // 401 은 로그인이 끝난 것 — 알림 · 로그인 화면 이동은 셸(SessionExpiryWatch)이 한 번만 한다
      if (res?.status !== 401) toast.error("상태 변경 실패")
      undo()
      return
    }
    const body = (await res.json().catch(() => null)) as { ask?: ChildrenAsk; movedIds?: string[] } | null
    if (body?.ask) {
      // 기다리는 사이 다른 칸으로 또 옮겼으면 그 이동이 묻는다
      if (latestMoves.current[taskId] !== to) return
      const { ids, blocked } = body.ask
      const label = COLUMNS.find((c) => c.key === to)!.label
      const question: PendingQuestion = { key: ++questionKey.current, taskId, to, label, ids, count: ids.length, blocked, undo }
      setQuestions((q) => [...q, question])
      return
    }
    // 서버가 옮기지 않은 하위 카드(그 사이 끝난 업무)는 제자리로
    if (below.length) {
      const moved = new Set(body?.movedIds ?? [])
      const kept = below.filter((id) => !moved.has(id))
      if (kept.length) setMoves((m) => undoMoves(m, kept, to, {}))
    }
    router.refresh()
  }

  function closeQuestion(q: PendingQuestion) {
    setLastQuestion(q)
    setQuestions((all) => all.filter((x) => x.key !== q.key))
  }

  function answer(q: PendingQuestion, choice: "with" | "only", remember: boolean) {
    closeQuestion(q)
    if (remember)
      void onChildrenMove?.(choice).then((ok) => {
        if (!ok) toast.error("선택을 저장하지 못했습니다")
      })
    const onBoard = new Set(tasks.map((t) => t.id))
    const below = choice === "with" ? q.ids.filter((id) => onBoard.has(id)) : []
    const undoBelow = below.length ? place([...below, q.taskId], q.to) : null
    void save(q.taskId, q.to, choice, below, () => {
      q.undo()
      undoBelow?.()
    })
  }

  const question = questions[0] ?? lastQuestion

  return (
    // id 를 정해 둔다 — 비우면 dnd-kit 이 매기는 번호(DndDescribedBy-n)가 서버와 어긋나 hydration 오류가 난다
    <DndContext id="tasks-board" sensors={sensors} collisionDetection={pointerFirst} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      {/* 폰·좁은 창: 가로로 넘기면 한 화면에 한 컬럼 반밖에 안 보였다 — 네 상태를 탭으로 한눈에 두고
          고른 컬럼 하나를 꽉 채워 보여 준다 */}
      {/* 넓은 화면은 네 열을 한 줄에(가로 스크롤 없이 나눠 갖는다) — 가로 스크롤 칸이 있으면 열 머리가 위에 붙지 않는다 */}
      <div className="flex flex-col gap-2.5 px-3 pt-2 pb-3 md:grid md:grid-cols-4 md:items-start md:px-4 md:pb-4">
        <div
          role="tablist"
          aria-label="업무 상태"
          data-status-head
          className="sticky top-[var(--tasks-top,0px)] z-10 -mx-3 grid shrink-0 grid-cols-4 gap-1.5 bg-background/80 px-3 py-1.5 backdrop-blur-md md:hidden"
        >
          {COLUMNS.map((c) => (
            <StatusTab
              key={c.key}
              status={c.key}
              label={c.label}
              color={c.color}
              count={byStatus.get(c.key)?.length ?? 0}
              active={activeStatus === c.key}
              onSelect={() => setActiveStatus(c.key)}
            />
          ))}
        </div>
        {COLUMNS.map((c) => (
          <KanbanColumn
            key={c.key}
            status={c.key}
            label={c.label}
            color={c.color}
            tasks={byStatus.get(c.key) ?? []}
            rows={rowsByStatus.get(c.key) ?? []}
            tree={tree}
            inBoard={inBoard}
            active={activeStatus === c.key}
            members={members}
            onAssign={onAssign}
          />
        ))}
      </div>
      {/* 놓으면 카드는 이미 새 칸 맨 앞에 있다 — 끌던 모양을 원래 자리로 날려 보내지 않는다.
          기본 내려앉기는 새 칸에 카드가 그려지지 않으면(폰은 다른 탭의 열) 옛 자리로 날아가 「돌아온 듯」 보였다 */}
      <DragOverlay dropAnimation={null}>
        {dragging && (
          <div className="rotate-2 rounded-md border bg-card p-2.5 shadow-xl">
            <div className="text-[12.5px] font-medium">{dragging.name}</div>
            <div className="text-[10.5px] text-muted-foreground">#{dragging.slug}</div>
          </div>
        )}
      </DragOverlay>
      {question && (
        <MoveChildrenDialog
          key={question.key}
          question={question}
          open={questions[0]?.key === question.key}
          onChoose={(choice, remember) => answer(question, choice, remember)}
          onCancel={() => {
            closeQuestion(question)
            question.undo()
          }}
        />
      )}
    </DndContext>
  )
}
