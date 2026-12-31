/** 인턴에게 보내는 업무 행. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { internTaskRow } from "./intern-task"

const scope = { taskIds: new Set(["d", "e"]) }
const row = { id: "d", name: "맡은 업무", parentTaskId: "b", projectId: "p", productId: "q", categoryId: "c", project: { id: "p", name: "비밀" } }

test("범위 밖 상위 · 프로젝트 · 제품 · 분류의 id 를 지우고 나머지는 그대로 둔다", () => {
  assert.deepEqual(internTaskRow(row, scope), { id: "d", name: "맡은 업무", parentTaskId: null, projectId: null, productId: null, categoryId: null, project: null })
})

test("범위 안 상위는 남긴다", () => {
  assert.equal(internTaskRow({ ...row, id: "e", parentTaskId: "d" }, scope).parentTaskId, "d")
  assert.equal(internTaskRow({ ...row, parentTaskId: null }, scope).parentTaskId, null)
})

test("업무 행을 응답에 싣는 곳은 모두 이 함수를 지난다", () => {
  const uses = (f: string) => readFileSync(f, "utf8").match(/internTaskRow\(/g)?.length ?? 0
  assert.equal(uses("app/api/tasks/route.ts"), 2, "목록 · 만들기")
  assert.equal(uses("app/api/tasks/[taskId]/route.ts"), 3, "상세 · 상위 옮기기 · 고치기")
  assert.equal(uses("app/(main)/tasks/[taskId]/page.tsx"), 1, "업무 상세 화면")
})
