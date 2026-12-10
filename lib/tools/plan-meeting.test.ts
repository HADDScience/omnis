/** 회의록 만들기 도구(2026-12-10) — 칸 옮기기 · 날짜 확인 · 도구 노출. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"
import { meetingInputOf, stampLabel, stampsOf } from "./plan-meeting"
import { meetingTimeMismatch } from "@/lib/meeting-file-time"
import { MeetingNoteInputSchema } from "@/lib/schemas/meeting-note"
import { WORK_TOOLS } from "./defs-work"
import { toolPolicy } from "./registry"
import { ROUTE_COVERAGE } from "./route-coverage"

const ids: Record<string, string> = { 노혜린: "u-noh", 정우창: "u-jung" }
const idOf = (n: string) => ids[n] ?? null

test("칸 옮기기 — 시트와 같은 입력이 되고 같은 검증을 지난다(행사 · 사내/바깥 참석자 · 세션별 안건)", () => {
  const { input, unknown } = meetingInputOf(
    {
      kind: "event", title: "2026 startup learning day", date: "2026-12-09", start_time: "13:00", end_time: "17:30",
      place: "판교", org: "주최 기관",
      attendees: [{ member: "노혜린" }, { name: "김강사", affiliation: "바깥 회사" }],
      agenda: [{ title: "1강", notes: ["메모 한 줄", ""] }, { title: "2강", notes: ["둘"], owner: "정우창" }],
      takeaways: "참고", press_plan: "planned",
    },
    idOf,
  )
  assert.deepEqual(unknown, [])
  const p = MeetingNoteInputSchema.safeParse(input)
  assert.ok(p.success, JSON.stringify(p.error?.issues))
  assert.deepEqual(p.data!.attendees, [{ userId: "u-noh" }, { name: "김강사", affiliation: "바깥 회사" }])
  assert.deepEqual(p.data!.agenda[0].notes, ["메모 한 줄"])
  assert.equal(p.data!.agenda[1].ownerUserId, "u-jung")
  assert.equal(p.data!.pressPlan, "planned")
})

test("거부 — 모르는 사내 이름은 모으고, 시트 검증이 막는 입력은 막힌다", () => {
  const { unknown } = meetingInputOf({ attendees: [{ member: "없는사람" }], agenda: [{ title: "a", owner: "또없음" }] }, idOf)
  assert.deepEqual(unknown, ["없는사람", "또없음"])
  const noAgenda = meetingInputOf({ kind: "event", title: "t", date: "2026-12-09", agenda: [] }, idOf)
  assert.equal(MeetingNoteInputSchema.safeParse(noAgenda.input).success, false)
  const badTime = meetingInputOf({ kind: "event", title: "t", date: "2026-12-09", start_time: "15:00", end_time: "14:00", agenda: [{ title: "a" }] }, idOf)
  assert.equal(MeetingNoteInputSchema.safeParse(badTime.input).success, false)
  // 기사화를 주지 않으면 미정
  const plain = meetingInputOf({ kind: "event", title: "t", date: "2026-12-09", agenda: [{ title: "a" }] }, idOf)
  assert.equal(MeetingNoteInputSchema.parse(plain.input).pressPlan, "undecided")
})

// 2026-12-09 18:20 서울 = 09:20 UTC
const msg = (iso: string, files: { name: string; mimeType: string }[] = []) => ({ createdAt: new Date(iso), files })

test("날짜 확인 — 근거 글 · 첨부 시각 가운데 회의록 날짜와 같은 날이 하나도 없을 때만 멈춘다(#347 과 같은 규칙)", () => {
  const stamps = stampsOf([msg("2026-12-09T09:20:00Z", [{ name: "20261209_100215.jpg", mimeType: "image/jpeg" }])], [])
  assert.equal(meetingTimeMismatch(stamps, "2026-12-09"), null)
  const off = meetingTimeMismatch(stamps, "2026-12-10")
  assert.ok(off)
  assert.equal(stampLabel(off!), "근거 글 2026.12.09 18:20")
  // 다음 날 올린 메모라도 첨부가 그날이면 맞는 것으로 본다
  const next = stampsOf([msg("2026-12-10T01:00:00Z", [{ name: "IMG_20261209_143000.jpg", mimeType: "image/jpeg" }])], [])
  assert.equal(meetingTimeMismatch(next, "2026-12-09"), null)
  // 붙일 파일(아직 글에 없는 것)도 이름의 시각을 본다. 시각을 모르는 파일은 견주지 않는다
  const fileOnly = stampsOf([], [{ name: "GMT20261208-020214_Recording.mp4", mimeType: "video/mp4" }, { name: "메모.pdf", mimeType: "application/pdf" }])
  const z = meetingTimeMismatch(fileOnly, "2026-12-09")
  assert.equal(stampLabel(z!), "첨부 녹화 2026.12.08 11:02")
  assert.equal(meetingTimeMismatch(stampsOf([], [{ name: "메모.pdf", mimeType: "application/pdf" }]), "2026-12-09"), null)
})

test("노출 — MCP · 앱 AI(확인 카드) · 질문 경로(미리보기)에 열리고, 화면 저장 API 와 짝이다", () => {
  const def = WORK_TOOLS.find((t) => t.name === "create_meeting_note")
  assert.ok(def)
  const props = def!.inputSchema.properties as Record<string, unknown>
  for (const k of ["source_messages", "file_ids", "date_confirmed", "confirm", "press_plan", "room", "task"]) assert.ok(k in props, k)
  assert.deepEqual({ ...toolPolicy("create_meeting_note") }, { mcp: true, agent: "write", ask: "preview", confirm: "param", agentDropProps: ["confirm"] })
  assert.deepEqual(ROUTE_COVERAGE["meeting-notes POST"], ["create_meeting_note"])
})
