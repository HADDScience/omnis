// PC 위 nav(떠 있는 캡슐)를 접는다 — 접으면 탭 글자를 숨기고 아이콘만 남긴다(2026-12-10 결정).
// 사람별로 서버(User.workspaceLayout.navCollapsed)에 남긴다 — 새로고침 · 다른 기기에서도 그대로. 기본은 펼침.
// 폰 하단 탭에는 쓰지 않는다.
import { z } from "zod"
import { CHILDREN_MOVE_KEY, ChildrenMoveSchema } from "@/lib/task-children-move"

export const NAV_COLLAPSED_KEY = "navCollapsed"

/** 저장된 레이아웃 → 접힘. 값이 없거나 이상하면 펼침(false) */
export function navCollapsedFrom(layout: unknown): boolean {
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return false
  return (layout as Record<string, unknown>)[NAV_COLLAPSED_KEY] === true
}

/**
 * PATCH /api/workspace-layout 이 받는 칸 — 여기 적은 칸만 서버가 합친다(다른 칸 · 다른 기능의 값을 덮지 않게).
 * nodes · viewport 는 업무 관계도의 카드 자리와 화면이다. 통째로 바꾸는 PUT 은 아카이브 탭만 쓴다(읽어서 합친 뒤)
 */
export const WorkspaceLayoutPatchSchema = z
  .object({
    [NAV_COLLAPSED_KEY]: z.boolean(),
    [CHILDREN_MOVE_KEY]: ChildrenMoveSchema,
    nodes: z.record(z.string(), z.object({ x: z.number(), y: z.number() })),
    viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }).nullable(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, "바꿀 칸이 없습니다")
