// 인턴에게 보내는 업무 행 — 볼 수 없는 것을 가리키는 id 를 지운다. DB 를 읽지 않는 순수 함수.
// 이름만 지우고 id 를 남기면, 볼 수 없는 상위 업무가 있다는 것과 어떤 업무들이 같은 상위 · 프로젝트에 묶이는지가 드러난다(2026-12-31).

/** 상위 업무는 범위 안일 때만, 프로젝트 · 제품 · 분류는 늘 비운다(회사 전체 목록이다). 업무 행을 그대로 응답에 싣는 곳은 모두 이것을 지난다 */
export function internTaskRow<T extends { parentTaskId: string | null }>(
  task: T,
  scope: { taskIds: ReadonlySet<string> }
): Omit<T, "project" | "projectId" | "productId" | "categoryId" | "parentTaskId"> & {
  project: null
  projectId: null
  productId: null
  categoryId: null
  parentTaskId: string | null
} {
  return {
    ...task,
    project: null,
    projectId: null,
    productId: null,
    categoryId: null,
    parentTaskId: task.parentTaskId && scope.taskIds.has(task.parentTaskId) ? task.parentTaskId : null,
  }
}
