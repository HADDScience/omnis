// 분류가 읽는 곳(C1). 실행: pnpm test:unit — DB 없이 조건 모양만 본다. 실제 DB 는 tests/feature/classify-omnis-source.spec.ts
import { test } from "node:test"
import assert from "node:assert/strict"
import { PUBLIC_MESSAGE_WHERE } from "@/lib/chat-rooms"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { sourceWhere } from "./source"

const COMPANY = { room: { kind: "COMPANY", OR: [{ collect: null }, { collect: true }] } }
const PEOPLE = { room: { kind: { in: ["GROUP", "DM"] }, collect: true }, NOT: { authorId: SYSTEM_USER_ID, externalSpeakerId: null } }
// 전달한 글은 원래 글에서 이미 읽었다(lib/chat-forward.ts)
const NOT_FORWARDED = { forward: { is: null } }

test("원천 조건 — company 만이면 수집이 켜진 방(값 없는 전사방 · 켠 단톡방 · 1:1)", () => {
  assert.deepEqual(sourceWhere(["company"]), { OR: [COMPANY, PEOPLE], ...NOT_FORWARDED })
  assert.deepEqual(sourceWhere([]), { OR: [COMPANY, PEOPLE], ...NOT_FORWARDED })
  // 전사방 조건은 공개 글 조건이 고르는 방 종류 안에 든다(공개 글 = 전사방 · 공개 업무의 업무방, 2026-12-28)
  assert.ok((PUBLIC_MESSAGE_WHERE.AND[0].room?.kind.in as string[]).includes(COMPANY.room.kind))
})

test("원천 조건 — omnis 를 넣으면 옴니스 1:1 방의 사람 글만 더한다(옴니스 답 · 카톡 화자 · 다른 방은 아님)", () => {
  assert.deepEqual(sourceWhere(["company", "omnis"]), {
    OR: [COMPANY, PEOPLE, { room: { kind: "OMNIS_DM" }, authorId: { not: SYSTEM_USER_ID }, externalSpeakerId: null }],
    ...NOT_FORWARDED,
  })
})
