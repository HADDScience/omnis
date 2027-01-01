"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { toStatus } from "@/lib/task-children-move"

export interface MoveQuestion {
  taskId: string
  /** 옮길 칸 이름 */
  label: string
  count: number
  blocked: number
}

/**
 * 보드에서 상위 업무를 옮긴 뒤 — 하위 업무도 같이 옮길지 묻는다. 닫으면(Esc · 바깥 · ×) 이동을 취소한다.
 * 물음마다 key 를 바꿔 새로 그린다 — 「다시 보지 않기」 가 앞 물음에서 넘어오지 않게
 */
export function MoveChildrenDialog({
  question,
  open,
  onChoose,
  onCancel,
}: {
  question: MoveQuestion
  open: boolean
  onChoose: (choice: "with" | "only", remember: boolean) => void
  onCancel: () => void
}) {
  const [remember, setRemember] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent data-move-children={question.taskId}>
        <DialogHeader>
          <DialogTitle className="pr-8 leading-snug">
            하위 업무 {question.count}개도 {toStatus(question.label)} 옮길까요?
          </DialogTitle>
          {question.blocked > 0 && <DialogDescription>권한이 없는 하위 업무 {question.blocked}개는 옮기지 않습니다</DialogDescription>}
        </DialogHeader>
        <label className="touch-target flex w-fit cursor-pointer items-center gap-2 text-sm text-muted-foreground">
          <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
          다시 보지 않기
        </label>
        <DialogFooter>
          <Button type="button" variant="outline" className="touch-target" onClick={() => onChoose("only", remember)}>
            이 업무만
          </Button>
          <Button type="button" className="touch-target" onClick={() => onChoose("with", remember)}>
            함께 옮기기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
