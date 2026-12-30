"use client"

import type { TaskPlan } from "@/lib/task-series"
import { TaskCmdModalV2 } from "./task-cmd-modal-v2"

interface TaskCmdModalProps {
  open: boolean
  rawCommand: string
  onClose: () => void
  /** 지시한 방과 그 참여자 — 지시 글 · 카드가 이 방에 올라간다(lib/task-origin.ts) */
  roomId?: string
  memberIds?: string[]
  /** 「업무 지시」 폼에서 온 여러 담당 · 반복 */
  plan?: TaskPlan
}

/**
 * 라우터 — V1 prompt 기반 모달은 TaskAiDraftSchema와 맞지 않아 폐기.
 * v2: 인라인 폼 (rhf+zod, dirtyFields 보존, #전체 게시 폐기)
 */
export function TaskCmdModal(props: TaskCmdModalProps) {
  return <TaskCmdModalV2 {...props} />
}
