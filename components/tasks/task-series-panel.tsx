"use client"

import { useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { apiUrl } from "@/lib/base-path"
import type { SeriesPatch } from "@/lib/schemas/task-series"
import { SERIES_FREQ_LABEL } from "@/lib/task-series"
import type { SeriesView } from "@/lib/task-series-server"
import { SeriesRounds } from "./series-rounds"

/** 업무 상세의 「반복」 — 회차 목록. 지시자는 남은 회차를 고치고 반복을 멈춘다(막는 일은 서버 updateSeries) */
export function TaskSeriesPanel({ taskId, series, users }: { taskId: string; series: SeriesView; users: { id: string; name: string }[] }) {
  const router = useRouter()
  const [view, setView] = useState(series)
  const [seen, setSeen] = useState(series)
  // 화면을 다시 읽으면(router.refresh) 서버 값으로 맞춘다
  if (seen !== series) {
    setSeen(series)
    setView(series)
  }
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)

  async function patch(body: SeriesPatch) {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch(apiUrl(`/api/task-series/${view.id}`), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      const data = (await res.json().catch(() => null)) as (SeriesView & { error?: string }) | null
      if (!res.ok || !data) throw new Error(data?.error ?? "고치지 못했습니다")
      setView(data)
      router.refresh()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "고치지 못했습니다")
    } finally {
      setBusy(false)
    }
  }

  const at = view.rounds.find((r) => r.taskId === taskId)?.seq
  const canEdit = view.canEdit && !view.stopped
  const left = view.rounds.some((r) => !r.created && !r.skipped)
  // 담당이던 퇴사자도 이름이 보이게
  const people = [...users, ...view.rounds.flatMap((r) => r.assignees).filter((a, i, all) => !users.some((u) => u.id === a.id) && all.findIndex((x) => x.id === a.id) === i)]

  return (
    <section className="glass flex flex-col gap-3 rounded-2xl p-4" data-task-series={view.id}>
      <div className="flex min-h-7 items-center gap-2">
        <h3 className="text-sm font-medium">반복</h3>
        <span className="text-[13px] text-muted-foreground">
          {SERIES_FREQ_LABEL[view.freq]}
          {at ? ` · ${at}/${view.rounds.length}회차` : ""}
        </span>
        {view.stopped && <Badge variant="secondary">멈춤</Badge>}
        {canEdit && left && (
          <Button size="sm" variant="ghost" className="touch-target ml-auto text-xs" disabled={busy} onClick={() => setAsking(true)} data-series-stop>
            반복 멈추기
          </Button>
        )}
      </div>
      <SeriesRounds
        rounds={view.rounds.map((r) => ({
          seq: r.seq,
          dueDate: r.dueDate,
          assigneeIds: r.assignees.map((a) => a.id),
          skipped: r.skipped,
          locked: r.created || !canEdit,
          end: r.taskId === taskId ? (
            <span className="shrink-0 px-3 text-[12.5px] text-muted-foreground">이 업무</span>
          ) : r.taskId ? (
            <Link href={`/tasks/${r.taskId}`} className="touch-target flex shrink-0 items-center px-3 text-[12.5px] underline underline-offset-2">
              열기
            </Link>
          ) : null,
        }))}
        users={people}
        single={view.rotate}
        busy={busy}
        onChange={(seq, change) => void patch({ rounds: [{ seq, ...change }] })}
      />
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>반복을 멈출까요?</AlertDialogTitle>
            <AlertDialogDescription>남은 회차는 만들어지지 않습니다. 이미 만든 업무는 그대로 남습니다.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              data-series-stop-confirm
              onClick={() => {
                setAsking(false)
                void patch({ stop: true })
              }}
            >
              멈추기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
