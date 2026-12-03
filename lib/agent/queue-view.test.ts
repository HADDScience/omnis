import assert from "node:assert/strict"
import { test } from "node:test"
import { mergeQueue } from "./queue-view"

test("서버 큐를 따르고, 넣는 중인 글만 뒤에 남긴다", () => {
  const i = (clientId: string, saving = false) => ({ clientId, ...(saving ? { saving } : {}) })
  assert.deepEqual(mergeQueue([i("a"), i("b", true)], [i("c")]), [i("c"), i("b", true)])
  assert.deepEqual(mergeQueue([i("a", true)], [i("a")]), [i("a")])
})
