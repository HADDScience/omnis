// 인턴 권한 — 허용 목록과 순수 판정(DB 없음). 판단하는 곳은 여기 한 군데다.
// 설계: omnis-reports/intern-role-design-261209.md §2. DB 를 읽는 쪽은 lib/access/principal.ts.
//
// 기본 거부: 화면 · API · AI 도구 모두 목록에 넣기 전까지 인턴에게 닫힌다. 새 라우트 · 새 도구가 생겨도 저절로 막힌다.
// 목록에 든 문을 지난 뒤의 행 거르기(업무 · 방 · 글 · 파일 · 카드 · NAS)는 principal.ts 의 범위로 한다.

import { needsLogin } from "../login-return"

export const GRANT_KINDS = ["knowledge_card", "category", "nas_folder", "task", "room"] as const
export type GrantKind = (typeof GRANT_KINDS)[number]
export const isGrantKind = (k: string): k is GrantKind => (GRANT_KINDS as readonly string[]).includes(k)

/** 경로 패턴 — `*` 는 한 마디, `:uuid` 는 uuid 한 마디, `**` 는 그 아래 전부(0마디 포함) */
type Rule = { path: string; methods?: readonly string[] }

/**
 * 인턴이 부를 수 있는 API(앞의 /api 는 뺀다). 문을 지난 뒤 각 라우트가 인턴 범위로 행을 거른다.
 * 회사 전체 자료(CRM · 재무 · IP · 회사 기록 · 과제 · 인증 · 사내 지식 목록 · 엮인 것 · 웍스 일정 · 프로젝트 · 활동 기록)는 넣지 않는다.
 */
export const INTERN_API: readonly Rule[] = [
  { path: "auth/**" },
  { path: "account/identities" },
  { path: "account/password" },
  { path: "account/password/snooze" },
  { path: "account/sessions" },
  { path: "invite/**" },
  { path: "health" },
  { path: "status" },
  { path: "errors" },
  { path: "feedback" },
  { path: "onboarding" },
  { path: "agent/**" },
  { path: "ai-survey" },
  { path: "ai-survey/banner" },
  { path: "ai-survey/submit" },
  { path: "ai-survey/turn" },
  { path: "chat/drawer" },
  { path: "chat/drawer/download" },
  { path: "chat/folders/**" },
  { path: "chat/messages" },
  { path: "chat/messages/*" },
  // 글 전달 · 전달받은 회의록 PDF — 볼 수 있는 글만, 쓸 수 있는 방으로만(lib/chat-forward.ts, 2026-12-31)
  { path: "chat/messages/*/forward", methods: ["GET", "POST"] },
  { path: "chat/messages/*/meeting-pdf", methods: ["GET"] },
  { path: "chat/people-rooms" },
  { path: "chat/people-rooms/**" },
  { path: "chat/photos" },
  { path: "chat/prefs" },
  { path: "chat/rooms", methods: ["GET"] },
  { path: "chat/rooms/*/ask" },
  { path: "chat/rooms/running" },
  { path: "chat/search" },
  { path: "chat/self-room" },
  { path: "chat/task-rooms/*" },
  { path: "chat/threads/recent" },
  { path: "files" },
  { path: "files/:uuid" },
  { path: "files/:uuid/raw" },
  { path: "files/:uuid/thumb" },
  { path: "uploads" },
  { path: "uploads/token" },
  { path: "uploads/complete" },
  { path: "uploads/r2/**" },
  { path: "home/suggestions" },
  { path: "home/suggestions/events" },
  { path: "nas", methods: ["GET"] },
  { path: "notification-prefs" },
  { path: "notifications" },
  { path: "omnis", methods: ["GET"] },
  { path: "omnis/ask" },
  { path: "omnis/prompt-prefs" },
  { path: "omnis/prompts/*/answer" },
  { path: "omnis/recent-views" },
  { path: "omnis/source-messages" },
  { path: "push/**" },
  // 주간보고 — 자기 것만 쓰고 읽는다(lib/weekly-report.ts · lib/weekly-report-submit.ts 가 늘 본인으로 거른다, 2026-12-31). 지우기는 닫힘
  { path: "reports/weekly", methods: ["GET", "POST", "PATCH"] },
  { path: "reports/weekly/form", methods: ["GET", "POST"] },
  { path: "tasks" },
  { path: "tasks/*" },
  // 캘린더 — 본인 업무 마감만(lib/calendar/items.ts internCalendarItems). 웍스 일정은 보이지 않는다(2026-12-10).
  // 웍스 동기화(calendar/sync) · 캘린더 공개 범위(calendar/calendars/*)는 열지 않는다
  { path: "calendar", methods: ["GET"] },
  { path: "tasks/*/checklists" },
  { path: "tasks/*/start" },
  { path: "ui-metrics/events" },
  { path: "ui-metrics/survey" },
  { path: "users", methods: ["GET"] },
  { path: "workspace-layout" },
]

/**
 * 홈페이지 관리 API(앞의 /api/website 는 뺀다) — 인턴도 직원과 똑같이 쓴다(2026-12-30 정우창 결정).
 * 옴니스 쿠키가 아니라 SSO 토큰으로 들어오는 문이라 INTERN_API 와 표를 나눈다. 보는 곳은 lib/website-auth.ts requireWebsiteUser 하나다.
 * 새 라우트는 여기 적기 전까지 인턴에게 닫히고, lib/website-auth.test.ts 가 직원과 달라졌다고 실패한다 — 열지 닫을지 그때 정한다.
 * 칼럼 승인 · 수정 요청은 직원과 같이 검토자만 한다(lib/column/draft.ts decide).
 */
export const INTERN_WEBSITE_API: readonly Rule[] = [
  { path: "column/keywords", methods: ["GET", "POST"] },
  { path: "column/keywords/*", methods: ["POST"] },
  { path: "column/drafts", methods: ["GET", "POST"] },
  { path: "column/drafts/*", methods: ["GET", "PUT", "DELETE"] },
  { path: "column/drafts/*/*", methods: ["POST"] },
  { path: "media", methods: ["POST"] },
  { path: "posts/*", methods: ["PUT", "DELETE"] },
  { path: "posts/*/pin", methods: ["PUT"] },
  { path: "posts/order", methods: ["PUT"] },
  { path: "stats", methods: ["GET"] },
  { path: "translate", methods: ["POST"] },
]

/** 인턴이 여는 화면. 업무 상세 · 카드 · NAS 는 화면이 범위를 한 번 더 본다 */
export const INTERN_PAGES: readonly Rule[] = [
  { path: "chat/**" },
  { path: "tasks" },
  // 업무 상세만 — tasks/* 는 tasks/projects(회사 프로젝트 정리) · tasks/overview 까지 열었다(2026-12-14 점검)
  { path: "tasks/:uuid" },
  // 캘린더 — 본인 업무 마감만 보인다(2026-12-10)
  { path: "calendar" },
  // 주간보고 — 자기 것만(2026-12-31)
  { path: "reports" },
  { path: "reports/:uuid" },
  { path: "settings" },
  { path: "settings/profile" },
  { path: "settings/ai-survey" },
  { path: "omnis/:uuid" },
]

/** 인턴 메뉴에 남는 탭(components/layout/floating-nav.tsx TABS 의 key) */
export const INTERN_NAV_TABS: readonly string[] = ["chat", "tasks", "calendar"]

/** 인턴이 막힌 화면을 열면 가는 곳 */
export const INTERN_HOME = "/chat"

/**
 * 인턴이 쓸 수 있는 AI · MCP 도구. 도구 안에서 인턴 범위로 거른다(업무 · 방 · 파일 · 카드 · NAS · 검색 조각).
 * 이름이 없는 도구는 목록에도 안 뜨고 실행도 거절한다(runTool · toolsFor · agentToolSpecs).
 */
export const INTERN_TOOLS: ReadonlySet<string> = new Set([
  "search_knowledge",
  "ask_omnis",
  "list_rooms",
  "list_chat",
  "post_message",
  // 글 전달 — 볼 수 있는 글만, 쓸 수 있는 방으로만(2026-12-31)
  "forward_message",
  "get_task",
  "list_tasks",
  "create_task",
  "update_task",
  "update_checklist",
  "read_file",
  "upload_file",
  "create_upload_link",
  "list_notifications",
  "respond_notification",
  "home_suggestions",
  "list_my_questions",
  "read_guide",
  "list_members",
  "list_omnis_cards",
  "get_omnis_card",
  "browse_nas",
  "search_nas",
  "read_nas_file",
  // 주간보고 — 자기 것만(2026-12-31)
  "list_weekly_reports",
  "write_weekly_report",
])

export const internToolAllowed = (name: string) => INTERN_TOOLS.has(name)

/** 앱 AI(에이전트)에만 있는 도구 중 인턴에게 여는 것 — 이 대화 읽기 · 문서 초안 · 파일 만들기 · 기능 요청. 기록 제안(propose_records)과 작업대는 닫는다 */
const INTERN_AGENT_EXTRA: ReadonlySet<string> = new Set(["read_conversation", "draft_document", "create_file", "request_feature"])
export const internAgentToolAllowed = (name: string) => INTERN_TOOLS.has(name) || INTERN_AGENT_EXTRA.has(name)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function segments(p: string): string[] {
  return p.split("?")[0].split("#")[0].split("/").filter(Boolean)
}

/** 패턴 한 줄에 맞나 — `*` 한 마디, `**` 나머지 전부 */
export function pathMatches(pattern: string, path: string): boolean {
  const pat = segments(pattern)
  const seg = segments(path)
  for (let i = 0; i < pat.length; i++) {
    if (pat[i] === "**") return true
    if (i >= seg.length) return false
    if (pat[i] === ":uuid") {
      if (!UUID.test(seg[i])) return false
    } else if (pat[i] !== "*" && pat[i] !== seg[i]) return false
  }
  return pat.length === seg.length
}

function allowedBy(rules: readonly Rule[], path: string, method?: string): boolean {
  return rules.some((r) => pathMatches(r.path, path) && (!r.methods || !method || r.methods.includes(method.toUpperCase())))
}

/** /api/… 경로(앞의 basePath 는 뺀 것) — 인턴에게 열렸나. /api 로 시작하지 않으면 false */
export function internApiAllowed(apiPath: string, method: string): boolean {
  const seg = segments(apiPath)
  if (seg[0] !== "api") return false
  return allowedBy(INTERN_API, seg.slice(1).join("/"), method)
}

/** /api/website/… 경로 — 인턴에게 열렸나. 표에 없으면 닫힌다(새 라우트도) */
export function internWebsiteApiAllowed(apiPath: string, method: string): boolean {
  const seg = segments(apiPath)
  if (seg[0] !== "api" || seg[1] !== "website") return false
  return allowedBy(INTERN_WEBSITE_API, seg.slice(2).join("/"), method)
}

/** 홈페이지 관리 앱인가(lib/sso.ts 의 website-admin*) */
export const isWebsiteAdminApp = (appId: string) => appId === "website-admin" || appId.startsWith("website-admin-")

/** 인턴이 SSO 로 넘어갈 수 있는 사내 앱 — 홈페이지 관리만 */
export const internSsoAppAllowed = isWebsiteAdminApp

/** 이 계정이 이 앱의 SSO 를 쓸 수 있나 — 비활성 · 끝나는 날 지남 · 인턴에게 닫힌 앱이면 false */
export function ssoAccountAllowed(
  appId: string,
  user: { isActive: boolean; role: string; accessUntil: Date | null } | null,
  now = new Date()
): boolean {
  if (!user || !user.isActive || accessExpired(user.accessUntil, now)) return false
  return user.role !== "INTERN" || internSsoAppAllowed(appId)
}

/** 화면 경로 — 인턴에게 열렸나 */
export function internPageAllowed(pagePath: string): boolean {
  return allowedBy(INTERN_PAGES, segments(pagePath).join("/"))
}

/**
 * 인턴이 열면 화면을 그리기 전에 돌려보낼 주소인가 — 로그인 화면 묶음 app/(main) 아래(login-return PROTECTED_PREFIXES,
 * 새 폴더는 시험이 목록에 넣게 한다)인데 INTERN_PAGES 에 없는 것. /account(비밀번호 바꾸기)는 app/(auth) 라 뺀다.
 * proxy.ts 가 page 가 DB 를 읽기 전에 부른다 — layout 의 redirect 는 page 와 함께 그려져 자료가 응답에 실렸다(2026-12-14 점검).
 */
export function internPageGated(pagePath: string): boolean {
  const p = `/${segments(pagePath).join("/")}`
  if (p === "/account" || p.startsWith("/account/")) return false
  return needsLogin(p) && !internPageAllowed(p)
}

/** NAS 경로가 연 폴더 아래인가 — 경로는 / 로 나눈 마디 단위로 비교한다(「연구」 가 「연구소」 를 열지 않게) */
export function nasPathAllowed(path: string, folders: readonly string[]): boolean {
  const seg = segments(path)
  if (seg.some((s) => s === ".." || s === ".")) return false
  return folders.some((f) => {
    const fs = segments(f)
    return fs.length > 0 && fs.every((s, i) => seg[i] === s)
  })
}

/**
 * 끝나는 날이 지났나 — accessUntil 은 그 시각부터 막는다(초대 CLI 는 서울 날짜의 다음 날 0시를 넣는다).
 */
export const accessExpired = (accessUntil: Date | null | undefined, now = new Date()) => !!accessUntil && accessUntil.getTime() <= now.getTime()

/** 서울 날짜(YYYY-MM-DD) → 그 다음 날 0시(서울) — 「2027-02-24 까지」 는 2/25 00:00 KST 부터 막는다 */
export function untilFromSeoulDate(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`날짜는 YYYY-MM-DD 로: ${date}`)
  const d = new Date(`${date}T00:00:00+09:00`)
  if (Number.isNaN(d.getTime())) throw new Error(`없는 날짜: ${date}`)
  return new Date(d.getTime() + 24 * 60 * 60 * 1000)
}
