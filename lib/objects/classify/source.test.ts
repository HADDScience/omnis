// 분류가 읽는 곳(C1). 실행: pnpm test:unit — DB 없이 조건 모양만 본다. 실제 DB 는 tests/feature/classify-omnis-source.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { PUBLIC_MESSAGE_WHERE } from "@/lib/chat-rooms"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { sourceWhere } from "./source"

test("원천 조건 — company 만이면 지금과 같은 전사방 조건", () => {
  assert.deepEqual(sourceWhere(["company"]), PUBLIC_MESSAGE_WHERE)
  assert.deepEqual(sourceWhere([]), PUBLIC_MESSAGE_WHERE)
})

test("원천 조건 — omnis 를 넣으면 옴니스 1:1 방의 사람 글만 더한다(옴니스 답 · 카톡 화자 · 다른 방은 아님)", () => {
  assert.deepEqual(sourceWhere(["company", "omnis"]), {
    OR: [PUBLIC_MESSAGE_WHERE, { room: { kind: "OMNIS_DM" }, authorId: { not: SYSTEM_USER_ID }, externalSpeakerId: null }],
  })
})
