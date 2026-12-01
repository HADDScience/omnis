// 옴니스 AI 권한 모드 — 사용자가 고른 모드에 따라 쓰기 도구를 바로 실행 · 확인 카드 · 막음 중 어디로 보낼지 정한다.
// 순수 함수(prisma 없음). 시험: lib/agent/permission-mode.test.ts
//
// 모드(사람마다 User.agentPermissionMode, 기본 ASK — 이 기능 전의 동작)
//   ASK       매번 묻기 — 쓰기는 모두 확인 카드
//   AUTO      자동 승인 — 쓰기는 카드 없이 바로 실행한다. 다만 아래 ALWAYS_ASK 의 도구(위험 등급)는 여전히 카드
//   READ_ONLY 읽기만 — 쓰기 도구를 모델에 주지 않고, 그래도 부르면 막는다(막힌 이유가 모델에게 돌아가 답에 남는다)
//
// 서버가 정한다. 모드는 실행할 때마다 DB 에서 읽고(lib/agent/store.ts), 화면이 보낸 값은 저장할 때만 쓴다.
// 자동 승인도 확인 카드 규칙(lib/agent/approval.ts)을 건너뛰지 않는다 — 서버가 카드를 APPROVED 로 만들어 두고,
// 실행은 늘 그렇듯 checkExecution 을 지난다. 그래서 자동으로 실행한 쓰기도 카드(실행 기록 · 결과)가 남는다.
// 카드에 경고(재고가 0 이 됨 등)가 붙은 쓰기도 자동 승인에서 카드로 간다.
import { z } from "zod"

export const AGENT_PERMISSION_MODES = ["ASK", "AUTO", "READ_ONLY"] as const
export type AgentPermissionMode = (typeof AGENT_PERMISSION_MODES)[number]
export const DEFAULT_AGENT_PERMISSION_MODE: AgentPermissionMode = "ASK"

export const AGENT_PERMISSION_MODE_LABELS: Record<AgentPermissionMode, string> = {
  ASK: "매번 묻기",
  AUTO: "자동 승인",
  READ_ONLY: "읽기만",
}

/** PATCH /api/agent/permission-mode 본문 */
export const AgentPermissionModeSchema = z.object({ mode: z.enum(AGENT_PERMISSION_MODES) })

/** DB 값 → 모드. 모르는 값이면 기본(매번 묻기) — 더 느슨한 쪽으로 넘어가지 않는다 */
export function parseAgentPermissionMode(v: unknown): AgentPermissionMode {
  return (AGENT_PERMISSION_MODES as readonly unknown[]).includes(v) ? (v as AgentPermissionMode) : DEFAULT_AGENT_PERMISSION_MODE
}

// ─── 자동 승인에서도 확인을 받는 선 ─────────────────────────────────────
//
// 기존 위험 등급(lib/agent/tools.ts 머리말)의 「되돌리기 어려운 것」 을 넓혀 적는다.
//   삭제 · 되돌릴 수 없는 기록 · 남에게 알림이 가거나 남에게 보이는 글 · 바깥 공개 · 돈 · 권한과 공개 범위 · 지식재산권 기록 · 채용 결정
// 쓰기 도구는 전부 여기서 분류한다 — 시험이 앱 AI 쓰기 도구(레지스트리)와 이 표를 맞춰 본다. 표에 없는 쓰기는 카드로 간다.

type Ctx = { userName: string }
type Rule =
  | { auto: true }
  | { ask: string }
  /** 입력에 따라 — 확인이 필요하면 까닭, 아니면 null */
  | { askWhen: (input: Record<string, unknown>, ctx: Ctx) => string | null; why: string }

const AUTO: Rule = { auto: true }
const ask = (why: string): Rule => ({ ask: why })

const DELETE = "삭제 — 되돌릴 수 없다"
const IP = "지식재산권 기록 — 기존 위험 등급에서 되돌리기 어려운 것으로 둔다"
const MONEY = "돈 — 받을 돈 · 매출 · 비용이 바뀐다"
const NOTIFY = "남에게 알림이 가거나 남에게 보인다"
const PUBLIC = "바깥 공개 — 홈페이지에 바로 반영된다"
const ACCESS = "권한 · 공개 범위가 바뀐다"

/** 담당자 이름 가운데 나 아닌 사람이 있으면 알림이 간다(create_task · update_task 가 새 담당자에게 수락 알림을 보낸다) */
function othersIn(v: unknown, me: string): boolean {
  return Array.isArray(v) && v.some((n) => String(n).trim() !== me)
}

export const WRITE_RULES: Record<string, Rule> = {
  // ─── 삭제 ───
  delete_company_record: ask(DELETE),
  delete_sample: ask(DELETE),
  delete_production: ask(DELETE),
  delete_quote: ask(DELETE),
  delete_shipment: ask(DELETE),
  delete_stock_move: ask(DELETE),
  delete_payment: ask(`${DELETE} · 받을 돈이 바뀐다`),
  delete_tax_invoice: ask(`${DELETE} · 매출 · 미수금이 바뀐다`),
  delete_weekly_report: ask(DELETE),
  delete_omnis_card: ask(DELETE),
  delete_company_year: ask(DELETE),
  delete_website_post: ask(`${DELETE} · 홈페이지에서 바로 사라진다`),
  remove_grant_decision: ask(DELETE),
  manage_notifications: {
    askWhen: (i) => (i.action === "delete" ? "알림 지우기 — 되돌릴 수 없다" : null),
    why: "지우기(action=delete)만 — 되돌릴 수 없다. 읽음 표시는 바로",
  },

  // ─── 되돌릴 수 없는 기록 ───
  merge_projects: ask("프로젝트 합치기 — 되돌리는 길이 없다"),

  // ─── 남에게 알림 · 남에게 보이는 글 ───
  post_message: ask(`${NOTIFY} — 채팅 · 업무 스레드에 내 이름으로 글이 올라간다`),
  respond_notification: ask(`${NOTIFY} — 업무 수락 · 완료 확인이 지시자에게 간다`),
  create_task: {
    askWhen: (i, c) => (othersIn(i.assignees, c.userName) ? `${NOTIFY} — 담당자에게 업무 수락 알림이 간다` : null),
    why: "담당자에 나 아닌 사람이 있을 때 — 수락 알림이 간다",
  },
  update_task: {
    askWhen: (i, c) => (othersIn(i.assignees, c.userName) ? `${NOTIFY} — 새 담당자에게 업무 수락 알림이 간다` : null),
    why: "담당자를 바꾸며 나 아닌 사람을 넣을 때 — 수락 알림이 간다",
  },
  write_weekly_report: {
    askWhen: (i) => (i.submit === true ? "주간보고 제출 — 제출 완료로 표시돼 다른 사람이 본다" : null),
    why: "제출(submit=true)할 때만 — 제출 완료로 표시된다. 초안 저장은 바로",
  },
  send_feedback: ask(`${NOTIFY} — 개발 담당자에게 알림 · 메일이 간다`),
  request_feature: ask(`${NOTIFY} — 개발 담당자에게 요청이 넘어간다`),
  set_feature_status: ask(`${NOTIFY} — 요청한 사람들에게 완료 알림이 갈 수 있다`),

  // ─── 권한 · 공개 범위 ───
  manage_room: ask(`${ACCESS} — 방을 만들거나 초대하면 그 사람이 지난 글까지 본다`),
  set_calendar_audience: ask(`${ACCESS} — 구성원 모두의 캘린더 · AI 답에 일정이 보이거나 사라진다`),

  // ─── 바깥 공개 ───
  save_website_post: ask(PUBLIC),
  arrange_website_posts: ask(PUBLIC),
  column_draft_action: {
    askWhen: (i) =>
      i.action === "publish" ? `${PUBLIC} — 칼럼이 라이브러리 기사가 된다` : i.action === "discard" ? "칼럼 초안 버리기" : null,
    why: "게시(publish) · 버리기(discard)만 — 검토 요청 · 승인 · 수정 요청은 바로",
  },

  // ─── 돈 ───
  record_payment: ask(MONEY),
  settle_payments: ask(MONEY),
  import_tax_invoice: ask(`${MONEY} — 세금계산서가 매출 · 매입에 들어간다`),
  link_tax_invoice: ask(`${MONEY} — 견적의 세금계산서 표시와 미수금 묶음이 바뀐다`),
  set_ai_budget: ask(`${MONEY} — 모든 사람의 AI 사용 상한이 바로 바뀐다`),
  start_workbench: ask(`${MONEY} — 작업용 컴퓨터가 돌며 비용이 든다`),
  continue_workbench: ask(`${MONEY} — 작업용 컴퓨터가 상한 뒤 더 돈다`),

  // ─── 지식재산권 기록 ───
  add_progress: ask(IP),
  correct_ip: ask(IP),
  create_ip: ask(IP),
  add_ip_image: ask(IP),
  ip_save_communication: ask(IP),
  ip_save_action: ask(IP),
  ip_progress_edit: ask(IP),
  ip_image_edit: ask(IP),

  // ─── 채용 ───
  change_application_stage: ask("채용 결정 — 지원자의 단계(합격 · 불합격 등)를 사람이 정한다"),

  // ─── 자동 승인에서 바로 실행 — 내 기록 · 초안 · 고칠 수 있는 업무 기록 ───
  update_checklist: AUTO,
  write_omnis_card: AUTO,
  save_company_record: AUTO,
  decide_record_proposal: AUTO,
  upload_file: AUTO,
  record_sample: AUTO,
  update_sample: AUTO,
  create_org: AUTO,
  update_org: AUTO,
  record_stock: AUTO,
  record_production: AUTO,
  update_production: AUTO,
  create_quote: AUTO,
  update_quote: AUTO,
  record_shipment: AUTO,
  update_shipment: AUTO,
  create_project: AUTO,
  set_notification_prefs: AUTO,
  create_contact: AUTO,
  decide_inquiry: AUTO,
  manage_omnis_category: AUTO,
  restore_omnis_card: AUTO,
  decide_card_proposal: AUTO,
  manage_bookmarks: AUTO,
  update_company_profile: AUTO,
  save_company_year: AUTO,
  update_job_posting: AUTO,
  update_certification: AUTO,
  update_grant_decision: AUTO,
  add_grant_decision: AUTO,
  upload_website_media: AUTO,
  collect_column_keywords: AUTO,
  column_keyword_action: AUTO,
  create_column_draft: AUTO,
  update_column_draft: AUTO,
  link_nas_file: AUTO,
  draft_document: AUTO,
  create_file: AUTO,
  propose_records: AUTO,
  stop_workbench: AUTO,
}

/** 자동 승인에서도 확인을 받아야 하면 그 까닭. 바로 실행해도 되면 null. 표에 없는 도구는 확인을 받는다 */
export function alwaysAskReason(toolName: string, input: Record<string, unknown>, ctx: Ctx): string | null {
  const rule = WRITE_RULES[toolName]
  if (!rule) return "분류되지 않은 쓰기 도구"
  if ("auto" in rule) return null
  if ("ask" in rule) return rule.ask
  return rule.askWhen(input, ctx)
}

// ─── 판정 ───────────────────────────────────────────────────────────

export const READ_ONLY_BLOCK_REASON = "읽기만 모드라 실행하지 않았습니다"

export type WriteRoute =
  /** 카드 없이 바로 실행(서버가 카드를 승인해 둔다) */
  | { kind: "run" }
  /** 확인 카드 — 사람이 눌러야 실행 */
  | { kind: "card" }
  /** 막음 — 실행하지 않고 그 까닭을 모델에게 돌려준다 */
  | { kind: "block"; reason: string }

/**
 * 한 구간에 모델이 부른 쓰기들의 갈 곳.
 * 자동 승인이라도 한 번에 부른 쓰기 가운데 하나라도 확인이 필요하면 그 묶음은 모두 카드로 보낸다 —
 * 일부만 먼저 실행하면 남은 카드를 사람이 취소하거나 새 글로 넘겨도 이미 실행된 것을 되돌릴 수 없고,
 * 승인된 채 기다리던 카드가 「실행 중」 으로 남는다.
 */
export function routeWrites(
  mode: AgentPermissionMode,
  /** warning — 카드의 경고(재고가 0 이 되거나 모자람 등, WritePreview.warning). 있으면 자동 승인에서도 사람이 본다 */
  calls: { toolName: string; input: Record<string, unknown>; warning?: string }[],
  ctx: Ctx,
): WriteRoute[] {
  if (mode === "READ_ONLY") return calls.map(() => ({ kind: "block", reason: READ_ONLY_BLOCK_REASON }))
  if (mode === "ASK") return calls.map(() => ({ kind: "card" }))
  const anyAsk = calls.some((c) => !!c.warning || alwaysAskReason(c.toolName, c.input, ctx) !== null)
  return calls.map(() => ({ kind: anyAsk ? "card" : "run" }))
}

/** 모델에게 줄 도구 — 읽기만이면 쓰기 도구를 뺀다 */
export function toolsForMode<T extends { risk: string }>(specs: T[], mode: AgentPermissionMode): T[] {
  return mode === "READ_ONLY" ? specs.filter((s) => s.risk !== "write") : specs
}

/** 지시문 끝에 붙는 한 단락 — 매번 묻기는 지금 지시문 그대로라 붙이지 않는다 */
export function modeInstructions(mode: AgentPermissionMode): string {
  if (mode === "READ_ONLY") {
    return [
      "## 권한 모드: 읽기만",
      "사용자가 옴니스 쓰기를 「읽기만」 으로 골라 두었다. 이번 대화에서는 쓰기 도구가 없다 — 업무 · 카드 · 기록을 만들거나 고치거나 지울 수 없다.",
      "쓰기가 필요한 요청이면 하지 않았다는 것과 그 까닭(읽기만 모드)을 답에 분명히 적고, 하려던 내용을 미리 보여 준다. 마이 › 일반의 「옴니스 쓰기」 에서 바꿀 수 있다고 알려 준다.",
    ].join("\n")
  }
  if (mode === "AUTO") {
    return [
      "## 권한 모드: 자동 승인",
      "사용자가 옴니스 쓰기를 「자동 승인」 으로 골라 두었다. 대부분의 쓰기 도구는 확인 카드 없이 바로 실행된다 — 도구 설명의 「확인 카드가 뜬다」 는 아래 경우에만 해당한다.",
      "삭제 · 돈 · 남에게 알림이 가거나 보이는 글 · 바깥 공개 · 권한 · 지식재산권 기록 · 채용 결정은 여전히 확인 카드를 거친다.",
      "도구 결과를 보고 실제로 실행됐는지 확인한 뒤 답한다. 실행되지 않았으면 실행했다고 쓰지 않는다.",
    ].join("\n")
  }
  return ""
}
