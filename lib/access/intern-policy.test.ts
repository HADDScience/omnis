/**
 * 인턴 권한 표 — 경로 패턴 · NAS 폴더 · 기간 · 도구. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { SSO_APPS } from "../sso"
import {
  accessExpired,
  internAgentToolAllowed,
  internApiAllowed,
  internPageAllowed,
  internPageGated,
  internSsoAppAllowed,
  internToolAllowed,
  nasPathAllowed,
  pathMatches,
  ssoAccountAllowed,
  untilFromSeoulDate,
} from "./intern-policy"

const ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e"

test("경로 패턴 — * 는 한 마디, ** 는 아래 전부, :uuid 는 uuid 한 마디", () => {
  assert.equal(pathMatches("tasks/*", "tasks/abc"), true)
  assert.equal(pathMatches("tasks/*", "tasks/abc/rebuild-status"), false)
  assert.equal(pathMatches("chat/**", "chat/task/abc"), true)
  assert.equal(pathMatches("files/:uuid", `files/${ID}`), true)
  assert.equal(pathMatches("files/:uuid", "files/not-a-uuid"), false)
  assert.equal(pathMatches("tasks", "tasks/abc"), false)
})

test("API — 열린 것과 닫힌 것, 메서드로 나뉜 것", () => {
  assert.equal(internApiAllowed("/api/chat/messages", "POST"), true)
  assert.equal(internApiAllowed("/api/tasks/abc", "PATCH"), true)
  // 글 전달 — 권한은 라우트가 글 · 방마다 다시 본다(lib/chat-forward.ts). 그 밖의 하위 경로는 닫힘
  assert.equal(internApiAllowed("/api/chat/messages/abc/forward", "POST"), true)
  assert.equal(internApiAllowed("/api/chat/messages/abc/meeting-pdf", "GET"), true)
  assert.equal(internApiAllowed("/api/chat/messages/abc/meeting-pdf", "POST"), false)
  assert.equal(internApiAllowed("/api/chat/messages/abc/other", "GET"), false)
  assert.equal(internApiAllowed("/api/meeting-notes/abc/pdf", "GET"), false)
  assert.equal(internApiAllowed("/api/chat/rooms", "GET"), true)
  assert.equal(internApiAllowed("/api/chat/rooms", "POST"), false)
  assert.equal(internApiAllowed("/api/omnis", "GET"), true)
  assert.equal(internApiAllowed("/api/omnis", "DELETE"), false)
  // 캘린더는 읽기만(본인 업무 마감 — lib/calendar/items.ts). 웍스 동기화 · 캘린더 공개 범위는 닫힘
  assert.equal(internApiAllowed("/api/calendar", "GET"), true)
  assert.equal(internApiAllowed("/api/calendar", "POST"), false)
  assert.equal(internApiAllowed("/api/calendar/sync", "POST"), false)
  assert.equal(internApiAllowed("/api/calendar/calendars/abc", "PATCH"), false)
  // 주간보고는 읽고 쓰기만 — 지우기는 닫힘
  for (const m of ["GET", "POST", "PATCH"]) assert.equal(internApiAllowed("/api/reports/weekly", m), true, m)
  assert.equal(internApiAllowed("/api/reports/weekly", "DELETE"), false)
  assert.equal(internApiAllowed("/api/reports/weekly/form", "POST"), true)
  for (const closed of ["/api/crm/orgs", "/api/ip", "/api/projects", "/api/objects", "/api/admin/users", "/api/tasks/abc/rebuild-status"])
    assert.equal(internApiAllowed(closed, "GET"), false, closed)
  assert.equal(internApiAllowed("/chat", "GET"), false)
})

test("화면 — 채팅 · 업무 · 캘린더 · 내 주간보고 · 내 설정 · 연 카드만", () => {
  for (const open of ["/chat", "/chat/task/abc", "/tasks", `/tasks/${ID}`, "/calendar", "/reports", `/reports/${ID}`, "/settings", "/settings/profile", `/omnis/${ID}`])
    assert.equal(internPageAllowed(open), true, open)
  for (const closed of ["/", "/home", "/crm", "/ip", "/omnis", "/omnis/types", "/settings/ai-budget", "/admin", "/nas", "/tasks/projects", "/tasks/overview", "/tasks/abc", `/tasks/${ID}/x`, "/reports/abc", `/reports/${ID}/x`])
    assert.equal(internPageAllowed(closed), false, closed)
})

test("화면 차단 — app/(main) 아래 연 화면이 아닌 것은 전부 proxy 가 돌려보낸다(새 폴더도), 로그인 · 비밀번호 · 초대는 아니다", () => {
  const dirs = fs.readdirSync(path.join(process.cwd(), "app/(main)"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  for (const d of dirs) if (!["chat", "tasks", "calendar", "reports", "settings"].includes(d)) assert.equal(internPageGated(`/${d}`), true, d)
  for (const closed of ["/crm/orgs", "/crm/quotes", "/crm/invoices", "/crm/samples", "/crm/inventory", "/omnis/records", "/omnis/grants", "/omnis/market", "/omnis/certs", "/tasks/projects", "/settings/ai-budget"])
    assert.equal(internPageGated(closed), true, closed)
  for (const open of ["/chat", "/tasks", `/tasks/${ID}`, "/calendar", "/settings/profile", `/omnis/${ID}`, "/account/password", "/login", "/invite/abc", "/sso/authorize", "/"])
    assert.equal(internPageGated(open), false, open)
})

test("NAS — 연 폴더 아래만, 마디 단위, .. 는 막는다", () => {
  const folders = ["/공유폴더/연구/인턴자료"]
  assert.equal(nasPathAllowed("/공유폴더/연구/인턴자료", folders), true)
  assert.equal(nasPathAllowed("/공유폴더/연구/인턴자료/1주차/a.pdf", folders), true)
  assert.equal(nasPathAllowed("/공유폴더/연구/인턴자료2", folders), false)
  assert.equal(nasPathAllowed("/공유폴더/연구", folders), false)
  assert.equal(nasPathAllowed("/공유폴더/연구/인턴자료/../재무", folders), false)
  assert.equal(nasPathAllowed("/공유폴더/연구", []), false)
})

test("기간 — 마지막 날 다음 날 0시(서울)부터 막는다", () => {
  const until = untilFromSeoulDate("2027-02-24")
  assert.equal(until.toISOString(), "2027-02-24T15:00:00.000Z")
  assert.equal(accessExpired(until, new Date("2027-02-24T14:59:59Z")), false)
  assert.equal(accessExpired(until, new Date("2027-02-24T15:00:00Z")), true)
  assert.equal(accessExpired(null), false)
  assert.throws(() => untilFromSeoulDate("2027/02/24"))
})

test("도구 — 인턴 표 밖은 닫힌다", () => {
  for (const open of ["search_knowledge", "get_task", "create_task", "post_message", "forward_message", "list_members", "browse_nas", "list_weekly_reports", "write_weekly_report"]) assert.equal(internToolAllowed(open), true, open)
  for (const closed of ["list_ip", "crm_overview", "list_calendar", "company_profile", "list_objects", "write_omnis_card", "list_tax_invoices", "delete_weekly_report", "list_projects"])
    assert.equal(internToolAllowed(closed), false, closed)
  assert.equal(internAgentToolAllowed("draft_document"), true)
  assert.equal(internAgentToolAllowed("propose_records"), false)
})

test("SSO — 인턴은 홈페이지 관리 앱으로만 넘어가고, 직원은 등록된 앱 전부", () => {
  const now = new Date("2026-12-30T00:00:00Z")
  const base = { isActive: true, accessUntil: null }
  const open = SSO_APPS.filter((a) => internSsoAppAllowed(a.id)).map((a) => a.id)
  assert.deepEqual(open.filter((id) => !id.endsWith("-dev")), ["website-admin", "website-admin-vercel", "website-admin-com"])
  for (const a of SSO_APPS) {
    assert.equal(ssoAccountAllowed(a.id, { ...base, role: "INTERN" }, now), open.includes(a.id), a.id)
    for (const role of ["MEMBER", "ADMIN"]) assert.equal(ssoAccountAllowed(a.id, { ...base, role }, now), true, a.id)
  }
  assert.equal(internSsoAppAllowed("website-administrator"), false)
  // 끝나는 날 지난 인턴 · 비활성 · 없는 계정
  assert.equal(ssoAccountAllowed("website-admin-com", { ...base, role: "INTERN", accessUntil: now }, now), false)
  assert.equal(ssoAccountAllowed("website-admin-com", { ...base, role: "MEMBER", isActive: false }, now), false)
  assert.equal(ssoAccountAllowed("website-admin-com", null, now), false)
})
