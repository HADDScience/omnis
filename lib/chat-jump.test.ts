/**
 * 채팅 목록 점프 · 폴링 커서(lib/chat-jump.ts). 실행: pnpm test:unit
 *
 * 2026-12-08 운영 전사방에서 본 구멍을 그대로 옮겼다 — 점프 목록 31건(끝 = 11/24 13:58) 뒤에 233건이 빠지고
 * 바로 12/7 17:16 · 12/8 09:49 가 이어졌다(~/work/omnis-reports/room-gap-display-261208.md).
 * 글 본문 · 사람은 쓰지 않는다. 시각 모양(카톡 이식분은 초 단위라 같은 시각이 있다)만 같게 만든다.
 *
 * 가짜 서버는 app/api/chat/messages/route.ts 의 쿼리를 lib/chat-cursor.ts 의 같은 조건으로 흉내 낸다.
 * 화면 쪽은 components/chat/chat-panel.tsx 의 각 처리기가 하는 순서대로 lib/chat-jump.ts 를 부른다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"

import { compareMessages, mergeIncoming, POLL_OVERLAP_MS } from "./chat-cursor"
import {
  afterNewer,
  afterPoll,
  beginJump,
  isJumped,
  landJump,
  newerCursor,
  pollAccepted,
  restart,
  sameGen,
  startCursors,
  type Edge,
  type FeedCursors,
} from "./chat-jump"

const PAGE = 30 // CHAT_PAGE_SIZE
const AROUND = 15 // route.ts AROUND_SIZE
const POLL_TAKE = 200
const isLocal = (m: Edge) => m.id.startsWith("temp-")
const t = (e: Edge) => new Date(e.createdAt).getTime()

/** route.ts GET 의 네 갈래 — 첫 읽기 · 폴링 · 위로 · 주변 */
class FakeServer {
  rows: Edge[]
  constructor(rows: Edge[]) {
    this.rows = [...rows].sort(compareMessages)
  }
  add(...rows: Edge[]) {
    this.rows = [...this.rows, ...rows].sort(compareMessages)
  }
  latest(): Edge[] {
    return this.rows.slice(-PAGE)
  }
  /** pollSince — 커서보다 10초 앞부터, 오름차순 200 */
  poll(after: Edge): Edge[] {
    return this.rows.filter((r) => t(r) > t(after) - POLL_OVERLAP_MS).slice(0, POLL_TAKE)
  }
  /** newerThan — 겹치지 않게, 오름차순 take */
  newer(after: Edge, take: number): Edge[] {
    return this.rows.filter((r) => compareMessages(r, after) > 0).slice(0, take)
  }
  /** olderThan — 내림차순 한 페이지를 뒤집어 */
  older(before: Edge): Edge[] {
    return this.rows.filter((r) => compareMessages(r, before) < 0).slice(-PAGE)
  }
  around(id: string): { messages: Edge[]; hasMoreNewer: boolean } {
    const i = this.rows.findIndex((r) => r.id === id)
    const older = this.rows.slice(Math.max(0, i - AROUND), i)
    const newer = this.rows.slice(i + 1, i + 1 + AROUND)
    return { messages: [...older, this.rows[i], ...newer], hasMoreNewer: newer.length === AROUND }
  }
}

/** ChatPanel 의 목록 · 커서. 요청은 「보냄」 과 「받음」 을 나눠 사이에 다른 일이 끼게 한다 */
class Screen {
  messages: Edge[]
  c: FeedCursors
  constructor(private server: FakeServer) {
    this.messages = server.latest()
    this.c = startCursors(this.messages.at(-1) ?? null)
  }
  /** fetchMessages — 출발: 점프 중이면 쉰다. 서버는 받은 그 순간의 글로 답한다 */
  sendPoll(): { gen: number; rows: Edge[] } | null {
    if (isJumped(this.c) || !this.c.poll) return null
    return { gen: this.c.gen, rows: this.server.poll(this.c.poll) }
  }
  receivePoll(p: { gen: number; rows: Edge[] }) {
    if (!pollAccepted(this.c, p.gen)) return
    this.messages = mergeIncoming(this.messages, p.rows, isLocal)
    this.c = afterPoll(this.c, p.rows)
  }
  /** loadAround — 보냄(세대 올림) · 받음(갈아 끼움) */
  sendJump(id: string) {
    this.c = beginJump(this.c)
    return { gen: this.c.gen, data: this.server.around(id) }
  }
  receiveJump(j: { gen: number; data: { messages: Edge[]; hasMoreNewer: boolean } }) {
    if (!sameGen(this.c, j.gen)) return
    this.messages = j.data.messages
    this.c = landJump(this.c, j.data.messages.at(-1) ?? null, j.data.hasMoreNewer)
  }
  /** loadNewer 를 점프가 끝날 때까지 — 아래로 끝까지 굴린다 */
  scrollToBottom() {
    for (let guard = 0; isJumped(this.c) && guard < 100; guard++) {
      const gen = this.c.gen
      const after = newerCursor(this.c)
      if (!after) return
      const newer = this.server.newer(after, PAGE)
      if (!sameGen(this.c, gen)) return
      const ids = new Set(this.messages.map((m) => m.id))
      this.messages = [...this.messages, ...newer.filter((m) => !ids.has(m.id))]
      this.c = afterNewer(this.c, newer, PAGE).cursors
    }
  }
  /** loadOlder — 보냄 · 받음 */
  sendOlder() {
    return { gen: this.c.gen, rows: this.server.older(this.messages[0]) }
  }
  receiveOlder(o: { gen: number; rows: Edge[] }) {
    if (!sameGen(this.c, o.gen)) return
    const ids = new Set(this.messages.map((m) => m.id))
    this.messages = [...o.rows.filter((m) => !ids.has(m.id)), ...this.messages]
  }
  backToLatest() {
    this.c = restart(this.c)
    this.messages = this.server.latest()
    this.c = { ...this.c, poll: this.messages.at(-1) ?? null }
  }
}

/** 목록이 서버의 한 구간을 빈틈없이 담았는가 — 빠진 글 수 */
function missing(screen: Screen, server: FakeServer): number {
  const ids = screen.messages.map((m) => m.id)
  const from = server.rows.findIndex((r) => r.id === ids[0])
  const to = server.rows.findIndex((r) => r.id === ids.at(-1))
  return to - from + 1 - ids.length
}

/**
 * 운영 모양: 점프 대상 앞 15건 · 대상 · 뒤 15건(끝 = 「13:58」), 그 뒤 233건, 마지막 「12/7 17:16」.
 * 카톡 이식분처럼 초 단위 — 두 글씩 같은 시각을 둔다.
 */
function companyRoom() {
  const base = Date.parse("2026-11-23T07:00:00Z")
  const rows: Edge[] = []
  for (let i = 0; i < 31 + 233 + 1; i++) {
    const at = base + Math.floor(i / 2) * 47 * 60_000 // 두 글씩 같은 시각
    rows.push({ id: `m${String(i).padStart(4, "0")}`, createdAt: new Date(at).toISOString() })
  }
  const target = rows[15].id
  const blockEnd = rows[30].id
  return { rows, target, blockEnd, last: rows.at(-1)! }
}

test("재현: 점프 직전에 떠난 폴링이 점프 뒤에 와도 점프 목록에 최신 글을 끼우지 않는다 — 아래로 굴리면 빈틈없이 최신까지", () => {
  const room = companyRoom()
  const server = new FakeServer(room.rows)
  const screen = new Screen(server)

  const poll = screen.sendPoll() // 3초 폴링이 떠났다(커서 = 「12/7 17:16」)
  assert.ok(poll)
  server.add({ id: "z-new", createdAt: new Date(t(room.last) + 3_600_000).toISOString() }) // 「12/8 09:49」 이식
  const late = screen.sendPoll() ?? poll
  const jump = screen.sendJump(room.target) // 검색 결과 · 날짜로 가기 · #m- 링크
  screen.receiveJump(jump)
  assert.equal(screen.messages.at(-1)!.id, room.blockEnd)
  screen.receivePoll(late) // 늦게 도착

  assert.equal(screen.messages.at(-1)!.id, room.blockEnd, "점프 목록 끝에 최신 글이 붙으면 안 된다")
  assert.equal(missing(screen, server), 0)

  screen.scrollToBottom()
  assert.equal(isJumped(screen.c), false, "최신까지 이었으면 점프가 끝난다")
  assert.equal(screen.messages.at(-1)!.id, "z-new")
  assert.equal(missing(screen, server), 0, "점프 목록 끝과 최신 사이가 빠지면 안 된다(운영 233건)")
})

test("재현: 점프 응답을 기다리는 사이에 도착한 폴링도 버린다", () => {
  const room = companyRoom()
  const server = new FakeServer(room.rows)
  const screen = new Screen(server)
  const poll = screen.sendPoll()!
  const jump = screen.sendJump(room.target)
  screen.receivePoll(poll) // 점프보다 먼저 왔지만 점프는 이미 떠났다
  screen.receiveJump(jump)
  screen.scrollToBottom()
  assert.equal(missing(screen, server), 0)
  assert.equal(screen.messages.at(-1)!.id, room.last.id)
})

test("점프 중 loadNewer 는 폴링 커서가 아니라 점프 목록 끝에서 잇고, 한 페이지가 다 차면 점프를 끝내지 않는다", () => {
  const room = companyRoom()
  const server = new FakeServer(room.rows)
  const screen = new Screen(server)
  screen.receiveJump(screen.sendJump(room.target))
  assert.equal(newerCursor(screen.c)?.id, room.blockEnd)
  const first = server.newer(newerCursor(screen.c)!, PAGE)
  const { cursors, ended } = afterNewer(screen.c, first, PAGE)
  assert.equal(first.length, PAGE)
  assert.equal(ended, false)
  assert.equal(cursors.jumpEnd?.id, first.at(-1)!.id)
})

test("최신으로 돌아간 뒤에 도착한 옛 응답(폴링 · 위로 불러오기 · 점프)은 버린다", () => {
  const room = companyRoom()
  const server = new FakeServer(room.rows)
  const screen = new Screen(server)
  screen.receiveJump(screen.sendJump(room.target))
  const older = screen.sendOlder()
  const jump = screen.sendJump(room.rows[100].id)
  screen.backToLatest()
  screen.receiveOlder(older)
  screen.receiveJump(jump)
  assert.equal(screen.messages.at(-1)!.id, room.last.id)
  assert.equal(screen.messages.length, PAGE)
  assert.equal(missing(screen, server), 0)
})

test("뒤가 더 없는 점프(최신 근처)는 점프가 아니다 — 폴링이 그 끝에서 잇는다", () => {
  const room = companyRoom()
  const server = new FakeServer(room.rows)
  const screen = new Screen(server)
  screen.receiveJump(screen.sendJump(room.rows.at(-5)!.id))
  assert.equal(isJumped(screen.c), false)
  assert.equal(screen.c.poll?.id, room.last.id)
  server.add({ id: "z-new", createdAt: new Date(t(room.last) + 60_000).toISOString() })
  screen.receivePoll(screen.sendPoll()!)
  assert.equal(screen.messages.at(-1)!.id, "z-new")
  assert.equal(missing(screen, server), 0)
})

test("restart 는 세대를 올리고 두 커서를 비운다 · 빈 점프 응답은 커서를 그대로 둔다", () => {
  const c = startCursors({ id: "a", createdAt: "2026-12-08T00:00:00.000Z" })
  const r = restart(c)
  assert.deepEqual(r, { gen: 1, poll: null, jumpEnd: null })
  assert.equal(pollAccepted(r, 0), false)
  const j = landJump(beginJump(c), null, true)
  assert.equal(j.poll?.id, "a")
  assert.equal(isJumped(j), false)
})
