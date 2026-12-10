// 옴니스 질문 — 화면(app/api/omnis/ask)과 MCP(hadd-omnis)가 같은 길을 쓴다.
//
// 검색(top-K) + 현황 전량(업무·지식재산권·CRM) + 생성. 라우트에서 그대로 옮겼다(2026-09-07).
import { gelLots, lotText, variantLabel } from "@/lib/crm-gel"
import { isUnassignedOpen } from "@/lib/task-unassigned"
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { assigneeLabel } from "@/lib/task-assignees"
import { retrieveContext, retrieveHybrid, type EmbeddingSource, type RetrievedChunk } from "@/lib/embeddings"
import { stockBalance, quoteTotals, QUOTE_STATUS_LABEL } from "@/lib/crm"
import { answerWithOmnis, embedTexts, runGeminiToolLoop, type GeminiFunctionDeclaration, type ToolLoopResult, type ToolLoopUsage } from "@/lib/ai"
import { writeActivity } from "@/lib/api"
import { listCases, listOpenTurns } from "@/lib/ip-data"
import type { OmnisTurn } from "@/lib/omnis-history"
import { seoulDayLabel } from "@/lib/calendar/time"
import { CALENDAR_WRITE_RULE, SOURCE_FILE_RULE } from "@/lib/agent/prompt"
import { factLookupRule, FACT_LOOKUP_TOOLS, isFactQuestion } from "@/lib/org-fact-fill"
import { sourceFactSuffixes } from "@/lib/source-messages"
import { ASK_PREVIEW_NAMES, ASK_READ_NAMES } from "@/lib/tools/registry"
import { budgetGate, budgetLeftFor, recordBigRun } from "@/lib/ai-budget"
import { GeminiQuotaError } from "@/lib/gemini-usage"
import { WRAP_UP_LABEL } from "@/lib/tool-loop-guard"
import { coreSet, selectRouteTools, startQueryEmbed, toolSelectionMode, type SelectionMs, type ToolSelection } from "@/lib/ask-tools"
import { checkSearchTypes, processBeforeSearch, TYPES_PROP } from "@/lib/objects/search"
import { audienceViewer } from "@/lib/objects/viewer"
import { internToolAllowed } from "@/lib/access/intern-policy"
import { isIntern, principalFor } from "@/lib/access/principal"
import { currentTenant } from "@/lib/tenant"
import { WEB_RULE } from "@/lib/agent/prompt"

export const SOURCE_LABEL: Record<EmbeddingSource, string> = {
  OMNIS_CARD: "옴니스 카드",
  TASK: "업무",
  WEEKLY_REPORT: "주간보고",
  CHAT_MESSAGE: "채팅",
  IP_CASE: "지식재산권",
  PHOTO: "사진",
  OBJECT: "옴니스 코어",
}

const STATUS_LABEL: Record<string, string> = {
  TODO: "할 일",
  IN_PROGRESS: "진행 중",
  REVIEW: "리뷰",
  DONE: "완료",
}

/**
 * 비보관 업무 전체를 구조화된 텍스트로 만든다.
 * RAG의 top-K 검색만으로는 "지연된 업무 전부"처럼 개수 제한 없는 집계 질문에
 * 누락이 생기므로, 업무 목록은 별도로 전량을 컨텍스트에 제공한다.
 */
export async function buildTaskOverview(): Promise<string> {
  const tasks = await prisma.task.findMany({
    where: { archived: false },
    select: {
      name: true,
      status: true,
      deadline: true,
      assignees: { select: { user: { select: { id: true, name: true } } } },
    },
  })
  if (tasks.length === 0) return ""

  const now = Date.now()
  const isOverdue = (t: (typeof tasks)[number]) =>
    t.status !== "DONE" && t.deadline !== null && t.deadline.getTime() < now

  const sorted = [...tasks].sort(
    (a, b) =>
      (a.deadline?.getTime() ?? Infinity) - (b.deadline?.getTime() ?? Infinity)
  )
  const overdueCount = tasks.filter(isOverdue).length
  const unassignedCount = tasks.filter((t) => isUnassignedOpen({ status: t.status, assigneeCount: t.assignees.length })).length
  const lines = sorted.map((t) => {
    const dl = t.deadline
      ? ` · 마감 ${t.deadline.toISOString().slice(0, 10)}${isOverdue(t) ? " (지연)" : ""}`
      : ""
    return `- ${t.name} · ${STATUS_LABEL[t.status] ?? t.status}${dl} · 담당 ${assigneeLabel(t.assignees)}`
  })
  return `전체 비보관 업무 ${tasks.length}건 · 지연 ${overdueCount}건 · 담당 미배정(미완료) ${unassignedCount}건\n${lines.join("\n")}`
}

/**
 * 지식재산권 전량을 구조화된 텍스트로 만든다.
 *
 * 업무 목록과 같은 이유다. "등록된 상표 전부", "거절결정 받은 건" 처럼 개수 제한이
 * 없는 질문은 top-K 검색으로는 조용히 몇 건을 빠뜨린다. 상표·특허를 합쳐 27건뿐이라
 * 한 줄 요약을 전량 실어도 컨텍스트가 넘치지 않는다 — 자세한 이력은 검색된 청크가 맡는다.
 */
/**
 * CRM 현황을 통째로 넘긴다.
 *
 * 재고·견적 합계 같은 것은 **계산되는 값**이라 임베딩에 넣으면 안 된다. 입고 한 번에
 * 낡고, 색인을 다시 만들기 전까지 틀린 숫자를 자신 있게 답한다. 그래서 업무·지식재산권과
 * 같은 방식으로 물어볼 때마다 세어서 넘긴다.
 *
 * 자료가 100건 남짓이라 전량을 넣어도 얼마 안 된다. 커지면 그때 줄인다.
 */
export async function buildCrmOverview(): Promise<string> {
  const [stockItems, quotes, samples, orgs, productions] = await Promise.all([
    prisma.crmProduct.findMany({
      where: { archived: false },
      orderBy: { code: "asc" },
      include: { stockMoves: true },
    }),
    prisma.crmQuote.findMany({
      orderBy: { quotedAt: "desc" },
      include: { org: true, items: { include: { product: true } } },
    }),
    prisma.crmSampleRequest.findMany({
      orderBy: { requestedAt: "desc" },
      include: { org: true, product: true },
    }),
    prisma.crmOrg.count(),
    prisma.crmProduction.findMany({
      orderBy: { producedAt: "desc" },
      take: 20,
      include: { product: true, material: true },
    }),
  ])
  const materials = stockItems.filter((p) => p.isMaterial)
  const gels = stockItems.filter((p) => p.gelType)
  const goods = stockItems.filter((p) => !p.isMaterial && !p.gelType)
  const num = (v: unknown) => (v == null ? null : Number(v))
  if (stockItems.length === 0 && quotes.length === 0 && samples.length === 0) return ""

  const parts: string[] = ["[CRM 현황]"]

  if (materials.length > 0) {
    parts.push(
      "원료 재고 — 그램으로 센다 (입고 − 출고)",
      ...materials.map((m) => {
        const { inQty, outQty, balance } = stockBalance(m.stockMoves)
        return `- ${m.name}: 현재고 ${balance}g (입고 ${inQty}g · 출고 ${outQty}g)`
      })
    )
  }

  if (gels.length > 0) {
    parts.push(
      "",
      "젤 재고 — (타입, 농도 %) 마다 총 ml 로 센다. 개수는 세지 않는다. 농도 % 는 g/100ml 라 원재료 차감 = 농도/100 × ml (g)",
      ...gels.flatMap((g) => {
        const lots = gelLots(g.stockMoves).filter((l) => l.ml !== 0)
        return lots.length ? lots.map((l) => `- ${variantLabel(g.name, l.conc || null)}: ${lotText(l)}`) : [`- ${g.name}: 재고 없음`]
      })
    )
  }

  const goodsWithStock = goods.filter((g) => g.stockMoves.length > 0)
  if (goodsWithStock.length > 0) {
    parts.push(
      "",
      "완제품 재고 — 개로 센다",
      ...goodsWithStock.map((g) => {
        const { balance } = stockBalance(g.stockMoves)
        return `- ${g.name}${g.spec ? ` (${g.spec})` : ""}: ${balance}개`
      })
    )
  }

  if (productions.length > 0) {
    parts.push(
      "",
      `생산 기록 ${productions.length}건 (최근순)`,
      ...productions.map(
        (p) =>
          `- ${p.code} ${p.producedAt.toISOString().slice(0, 10)} ${variantLabel(p.product.name, num(p.concentrationPct), num(p.totalMl))}` +
          ` · ${p.material ? `${p.material.name} ${Number(p.materialGrams)}g 사용` : "원재료 차감 없음"}`
      )
    )
  }

  // 제품 한 개에 드는 원료량. "몇 개 더 만들 수 있나" 를 물으면 이게 있어야 답한다.
  const recipes = goods.filter((g) => g.volumeMl && g.concentrationPct)
  if (recipes.length > 0) {
    parts.push(
      "",
      "배합 (1% 는 1ml 당 0.01g — g/100ml)",
      ...recipes.map((g) => {
        const per = (Number(g.volumeMl) * Number(g.concentrationPct)) / 100
        return `- ${g.name}${g.spec ? ` (${g.spec})` : ""}: ${g.volumeMl}ml · ${g.concentrationPct}% → 1개에 ${per}g`
      })
    )
  }

  if (quotes.length > 0) {
    const totals = quotes.map((q) => quoteTotals(q.items, q.discountAmount, q.vatRate))
    const grand = totals.reduce((a, t) => a + t.total, 0)
    parts.push(
      "",
      `견적 ${quotes.length}건 · 실 합계 ${grand.toLocaleString()}원`,
      ...quotes.map((q, i) => {
        const t = totals[i]
        const items = q.items
          .map((it) => `${it.product.gelType ? variantLabel(it.product.name, num(it.concentrationPct), num(it.volumeMl)) : `${it.product.name}${it.product.spec ? `(${it.product.spec})` : ""}`} ${it.quantity}개`)
          .join(", ")
        return `- ${q.code} ${q.quotedAt.toISOString().slice(0, 10)} ${q.org.name} · ${items} · ${QUOTE_STATUS_LABEL[q.status]} · ${t.total.toLocaleString()}원`
      })
    )
  }

  if (samples.length > 0) {
    const pending = samples.filter((s) => s.status === "PENDING").length
    parts.push(
      "",
      `샘플요청 ${samples.length}건 (미발송 ${pending}건)`,
      ...samples.map(
        (s) =>
          `- ${s.code} ${s.requestedAt.toISOString().slice(0, 10)} ${s.org.name}` +
          `${s.product ? ` · ${s.product.gelType ? variantLabel(s.product.name, num(s.concentrationPct), num(s.volumeMl)) : s.product.name}` : ""}` +
          `${s.request ? ` · ${s.request}` : ""}` +
          `${s.referral ? ` · 소개: ${s.referral}` : ""}` +
          ` · ${s.status === "SENT" ? "발송완료" : "미발송"}`
      )
    )
  }

  parts.push("", `거래 기관 ${orgs}곳`)
  return parts.join("\n")
}

export async function buildIpOverview(): Promise<string> {
  const cases = await listCases()
  if (cases.length === 0) return ""

  const line = (c: (typeof cases)[number]) => {
    const bits = [`${c.id} ${c.name}`, c.status]
    if (c.holder) bits.push(c.holder)
    if (c.appNo) bits.push(`출원 ${c.appNo}`)
    if (c.regNo) bits.push(`등록 ${c.regNo}`)
    if (c.registeredOn) bits.push(`등록일 ${c.registeredOn}`)
    else if (c.filedOn) bits.push(`출원일 ${c.filedOn}`)
    return `- ${bits.join(" · ")}`
  }

  const trademarks = cases.filter((c) => c.kind === "trademark")
  const patents = cases.filter((c) => c.kind === "patent")

  const parts = [
    `상표 ${trademarks.length}건`,
    trademarks.map(line).join("\n"),
    `특허 ${patents.length}건`,
    patents.map(line).join("\n"),
  ]

  // 아직 우리가 처리해야 하는 것 — 기한이 걸린 값이라 따로 뽑아 준다.
  const turns = (await listOpenTurns()).filter((t) => t.nextTurn === "us")
  if (turns.length > 0) {
    const lines = turns.map((t) => {
      const bits = [`${t.entityId} ${t.caseName}`, t.event ?? t.status ?? ""]
      if (t.dueOn) bits.push(`기한 ${t.dueOn}`)
      return `- ${bits.join(" · ")}`
    })
    parts.push(`우리 차례로 남은 지식재산권 업무 ${turns.length}건`, lines.join("\n"))
  }

  return parts.join("\n")
}


export interface AskSource { id: string; source: EmbeddingSource; sourceId: string; title: string; sourceLabel: string; similarity: number }

export interface AskMeta {
  /** 질문 경로가 실은 도구(lib/ask-tools.ts) — all 이면 전부, core_search 면 핵심 + 상위 N */
  /** ms: 고르기를 기다린 시간(total)과 단계별 — embed 질문 임베딩 · load 도구 벡터(loadFrom memory | db) · rank 순위 */
  tools?: { selection: ToolSelection; offered: number; fallback?: "embed_failed" | "timeout"; ms: SelectionMs }
  mode: "route" | "baseline"
  model: string
  /** 모델 호출 횟수 (route 는 2 이상) */
  calls: number
  usage: ToolLoopUsage
  /** 전체 · 모델 호출 합계 · 도구(검색·DB) 합계 */
  ms: { total: number; llm: number; tools: number }
  trace: { step: number; tool: string; args: Record<string, unknown>; resultChars: number; ms: number }[]
  /** 시간 · 컨텍스트 · 예산에 가까워 도구를 끊고 마무리했으면 그 까닭과 방법(lib/ai.ts ToolLoopResult) */
  wrappedUp?: ToolLoopResult["wrappedUp"]
}

export interface AskResult {
  id: string
  question: string
  answer: string
  sources: AskSource[]
  createdAt: Date
  /** 비용·시간 관찰용. 화면은 안 쓰고 e2e·벤치가 읽는다 */
  meta: AskMeta
}

/** 어느 길로 답할지. 기본은 도구 라우팅. 되돌릴 일이 있으면 OMNIS_ASK_MODE=baseline */
export function askMode(): "route" | "baseline" {
  return process.env.OMNIS_ASK_MODE === "baseline" ? "baseline" : "route"
}

export interface RouteOptions {
  model?: string
  thinking?: { budget?: number; level?: "minimal" | "low" | "medium" | "high" }
  /** 기록(OmnisQuery·활동) 없이 답만 — 벤치용 */
  dryRun?: boolean
  /**
   * 이번 질문 앞의 대화 — 메신저 옴니스 1:1 방이 넘긴다(lib/omnis-room.ts, 상한은 lib/omnis-history.ts).
   * MCP ask_omnis 와 오른쪽 패널 질문은 넘기지 않아 예전처럼 한 번 묻고 끝난다
   */
  history?: OmnisTurn[]
  /** 사용량(GeminiUsage) 기록 이름. 메신저 방은 "omnisAsk.room" 으로 따로 센다 */
  endpoint?: string
  /**
   * 이 질문에 쓸 수 있는 시간(ms) — 부르는 라우트의 maxDuration 에서 저장·응답 몫을 뺀 값.
   * 도구 루프는 단계 수가 아니라 이 시간 · 컨텍스트 · AI 예산에 닿기 직전에 멈추고 찾은 결과로 답한다(lib/tool-loop-guard.ts)
   */
  timeBudgetMs?: number
}

/**
 * 질문 시간 예산 기본값 — 오른쪽 패널(app/api/omnis/ask, maxDuration 120)과 MCP ask_omnis(app/api/ip-mcp, Vercel 기본 300초).
 * 메신저 옴니스 방은 라우트가 60초라 OMNIS_ROOM_TIME_BUDGET_MS 를 넘긴다
 */
export const ASK_TIME_BUDGET_MS = 100_000
export const OMNIS_ROOM_TIME_BUDGET_MS = 45_000

/** 질문 한 번 — 검색·생성·기록까지. 실패는 그대로 던진다(호출자가 응답 형식을 정한다). */
export async function askOmnis(question: string, userId: string): Promise<AskResult> {
  if (askMode() === "route") return askOmnisRoute(question, userId)
  return askOmnisBaseline(question, userId)
}

/** 1:1 방에서 앞선 대화가 함께 올 때만 덧붙인다 — 한 번 묻는 길(MCP · 패널)의 프롬프트는 그대로 둔다 */
const HISTORY_RULE = `
이 대화는 앞선 질문과 답에 이어집니다. 「그거」 「아까 그 업무」 「두 번째 것」 처럼 앞을 가리키는 말은 앞선 대화에서 대상을 찾아 답하세요.
앞선 답에 있던 건수 · 상태 · 금액은 그 사이 바뀌었을 수 있으니, 다시 답할 때는 도구로 확인하세요.
`

/**
 * 질문 경로에 여는 MCP 도구 — 읽기. 도구 레지스트리(lib/tools/registry.ts) ask: "read" 에서 나온다.
 * 이 경로에는 쓰기 전 확인 단계가 없어서, 쓰기 도구는 열지 않는다(레지스트리에 ask 를 적지 않으면 닫힌 채다).
 * search_knowledge · ip_overview 는 아래에서 이 경로 전용으로 따로 정의한다.
 */
export const ROUTE_READ_TOOLS = new Set(ASK_READ_NAMES.filter((n) => n !== "search_knowledge" && n !== "ip_overview"))

/**
 * 질문 경로에 「미리보기만」 으로 여는 쓰기 도구 — 레지스트리 ask: "preview"(confirm 으로 확인하는 도구만).
 * confirm 칸을 지우고 늘 confirm 없이 부른다 → 쓰지 않고 남길 내용만 돌려준다. 실제 기록은 옴니스 대화방의 확인 카드나 MCP confirm=true.
 */
export const ROUTE_PREVIEW_TOOLS = new Set(ASK_PREVIEW_NAMES)

export const PREVIEW_NOTE =
  "\n\n(질문 경로에서는 기록하지 않고 미리보기만 합니다. 기록하려면 옴니스 대화방에서 같은 내용을 말해 확인 카드에서 확인하거나, MCP 에서는 이 도구를 confirm=true 로 부르세요. 사용자에게 이 방법을 알려 주세요.)"

/** 미리보기 도구의 스키마 — confirm 칸을 지운다 */
export function routePreviewSchema(schema: { type: string; properties?: Record<string, unknown>; required?: string[] }) {
  const properties = { ...schema.properties }
  delete properties.confirm
  return { ...schema, properties }
}

/**
 * 질문 경로에서는 list_chat 의 방 보기(view=room)를 닫는다 — 이 경로의 근거는 전사방 · 업무 글뿐이다(검색 색인과 같다).
 * 답은 옴니스 기록(OmnisQuery)으로 남고 화면에 따라 여러 사람이 보는 자리에 붙을 수 있어, 단톡 · 1:1 글이 들어오면 안 된다.
 * 방 글은 MCP 에서 사용자가 직접 list_chat(view=room)으로 읽고, 앱 안에서는 요청한 사람만 보는 에이전트(lib/agent/tools.ts)가 읽는다.
 */
const ROUTE_ROOM_PROPS = ["room", "members", "since", "until", "query"]

export function routeToolSchema(name: string, schema: { type: string; properties?: Record<string, unknown>; required?: string[] }) {
  if (name !== "list_chat") return schema
  const properties = { ...schema.properties }
  for (const p of ROUTE_ROOM_PROPS) delete properties[p]
  const view = properties.view as { enum?: string[] } | undefined
  if (view?.enum) properties.view = { ...view, enum: view.enum.filter((v) => v !== "room") }
  return { ...schema, properties }
}

export function routeArgsRefusal(name: string, args: Record<string, unknown>): string | null {
  if (name === "list_chat" && args.view === "room") return "오류: 이 질문 경로에서는 단톡방 · 1:1 방 글을 읽지 않습니다."
  return null
}

export function routeSystemPrompt(today: string, userName: string, withHistory = false): string {
  return `당신은 HADD Science 의 사내 지식 비서 "옴니스" 입니다. 오늘은 ${today} 이고, 질문한 사람은 ${userName} 입니다.
직원의 질문에 답하려면 도구를 골라 부르세요. 한 번에 여러 도구를 불러도 됩니다. 필요한 만큼 부르되, 같은 도구를 같은 인자로 되풀이하지 마세요.
${withHistory ? HISTORY_RULE : ""}
도구 고르는 법:
- 대화 내용·진행 상황·"누가 뭐라고 했나" 는 search_knowledge 로 찾으세요. 사람 이름·기관명·제품명처럼 고유명사가 있으면 그것을 query 에 넣으세요.
- 업무 목록·마감·지연·담당자는 list_tasks (지연 업무는 overdue=true, 내 업무는 mine=true, 담당 미배정은 unassigned=true), 한 업무의 체크리스트·최근 대화는 get_task.
- 재고·견적·샘플·거래 기관은 crm_overview 또는 find_org. 제품 · 재고는 list_products. 샘플 전달을 CRM 에 남겨 달라고 하면 list_products 로 제품을 골라 record_sample(product_id)로 미리보기를 보여 주고 기록하는 방법을 알려 주세요(이 경로에서는 기록하지 않습니다), 상표·특허는 ip_overview, 정리된 지식은 list_omnis_cards → get_omnis_card.
- 회사 기본정보·사업자번호·매출·재무는 company_profile, 연혁·수상·정부과제·전시는 list_company_records, 인증·가점(단계 후보·준비·신청·심사 중·보유·갱신 필요·만료·중단, 접수 마감·담당·준비물 · TIPS 가점 · 이 인증으로 받을 공고 가점)은 list_certifications(한 건은 get_certification, 고치기 update_certification · 후보 올리기 add_certification), 국가과제 우리 결정(단계 준비·제출 완료·선정됨·미선정·수행 중·완료·중단, 담당·마감·선정·수행 기간)은 list_grant_decisions(올리기 add_grant_decision · 고치기 update_grant_decision · 내리기 remove_grant_decision — 노션에서 옮겨 온 결정은 내리지 않고 단계를 중단으로), 지원사업·R&D 공고(과제 후보 · 「이번 달 마감 과제」)는 search_grant_notices, 공고 가점 × 우리 인증(받을 수 있는 가점 · 예상 합계 · 근거 원문)은 grant_bonus_match, 세금계산서·기관별 매출은 list_tax_invoices, 인력·직함·참여연구원은 list_staff, 경쟁사는 list_market_companies, 「X 와 엮인 것 전부」 같은 관계는 get_context.
- 일정·행사·미팅·외근·「다음 주」「11/4」 같은 날짜 질문은 list_calendar(웍스 캘린더). 날짜는 오늘(서울)을 기준으로 YYYY-MM-DD 로 풀어 from·to 에 넣으세요.
- 사진을 찾으면(「~ 사진」 「~ 찍은 것」 「명함」 「포스터」) search_knowledge 를 sources=["PHOTO"] · limit 20 으로 부르세요. 사진 결과는 사진 속 모습 · 글자를 글로 옮긴 설명입니다.
- 사내 NAS(시놀로지 HADD Science 공유폴더)의 문서 · 서식 · 보고서는 search_nas(이름으로 찾기) → read_nas_file(내용 읽기). 폴더를 알면 browse_nas.
- 옴니스 안(search_knowledge · 업무 · 카드 · 기록)에서 답을 못 찾으면 「찾지 못했습니다」 로 끝내기 전에 search_nas 로 관련 파일 이름을 찾고, 맞는 파일을 read_nas_file 로 읽어 답하세요. NAS 파일로 답했으면 그 경로를 적으세요.
- 공개 웹 — 사내 자료에 없는 바깥 정보(회사 · 기관 공식 정보, 우편번호, 공고, 뉴스)는 web_search 로 찾고, 맞는 주소를 web_fetch 로 열어 읽으세요. 필요하면 여러 번 검색하고 여러 페이지를 열어도 됩니다.
- 첫 도구 결과로 충분하면 바로 답하세요. 부족할 때만 더 부르세요.

${CALENDAR_WRITE_RULE}

${factLookupRule("ask")}

답변 규칙:
- 도구 결과에 있는 내용만으로 답하세요. 옴니스와 NAS(search_nas) 모두에서 못 찾았을 때만, 추측하지 말고 "관련 내용을 찾지 못했습니다" 라고 답하세요. 사실값 질문은 위 순서대로 다 본 뒤에만 그렇게 답합니다.
- search_knowledge 결과를 근거로 쓰면 그 결과의 번호를 [1] 또는 [1, 3] 처럼 표기하세요. 다른 도구 결과는 번호 없이 씁니다.
${SOURCE_FILE_RULE}
${WEB_RULE}
- 번호는 문단이나 항목 끝에 한 번만 붙이세요. 같은 번호를 줄마다 되풀이하지 마세요. 표 칸 안에는 넣지 말고 표 바로 아래에 "근거 [1, 3]" 으로 모으세요.
- 건수·금액·재고는 도구 결과의 값을 그대로 쓰세요. "전부" 를 물으면 하나도 빠뜨리지 말고 나열하세요.
- 매출은 확정(결산서)·잠정(세금계산서 합)·계획 중 어느 것인지 밝히고, 단계가 다른 숫자를 더하지 마세요.
- 직원 연락처·생년월일·과학기술인번호는 list_staff 가 관리자에게만 줍니다. 결과에 없으면 관리자만 볼 수 있다고 안내하세요. 서명은 도구가 주지 않습니다.
- 한국어로 간결하게. 첫 줄에 질문에 대한 답을 한 문장으로 먼저 쓰세요.
- 사진을 찾는 질문이면 질문에 맞는 사진을 **빠짐없이** 근거 번호로 다세요. 화면은 번호를 단 사진을 답 아래에 한 묶음으로 보여 줍니다.
  사진마다 설명을 늘어놓지 말고, 행사 · 날짜처럼 같은 장면끼리 묶어 한두 줄로 무엇이 찍혔는지 쓰고 번호를 모아 붙이세요(예: 「○○ 행사 부스 — 10/14 · 10/16 [3, 4, 5]」).
  질문과 어긋나는 사진(도면 · 다른 회사 부스 등)에는 번호를 달지 마세요 — 번호를 단 사진은 모두 묶음에 뜹니다. 필요하면 번호 없이 「그 밖에 ~ 사진도 있습니다」 한 줄만 쓰세요.
  결과에 없는 사진을 두고 「이것만 있다」 처럼 단정하지 마세요.
- 같은 칸(이름·상태·번호·날짜 등)을 가진 항목이 3개 이상이면 마크다운 표로 정리하세요. 단, 사진은 표로 만들지 말고 위처럼 묶어 쓰세요.
- 묶음이 여럿이면 "### 소제목" 으로 나누고, 한 항목의 세부는 들여쓴 하위 목록("  - 상태: …")으로 쓰세요. 번호 제목 아래에 굵은 라벨 줄을 늘어놓지 마세요.
- 굵은 글씨는 꼭 짚어야 할 한두 곳에만 쓰세요.`
}

/**
 * ip_overview 설명 — 질문 경로 · 앱 AI 가 같이 쓴다. 건마다 지금 상태(단계) · 출원 · 등록 줄을 주므로(buildIpOverview)
 * 「○○ 상표 어디까지 갔어?」 같은 단계 질문의 첫 도구다. 그 건의 메일 · 대화 원문은 그다음 search_knowledge
 */
export const IP_OVERVIEW_DESCRIPTION =
  "상표·특허 전량을 한 건에 한 줄로 — 건마다 지금 상태(출원 · 심사 · 등록 단계) · 출원번호 · 출원일 · 등록번호 · 등록일 — 와 우리 차례로 남은 지식재산권 업무. 상표·특허 목록과, 「○○ 상표 출원 어디까지 갔어?」 처럼 한 건이 지금 어느 단계인지 물으면 먼저 쓴다. 그 건을 두고 오간 메일 · 대화 원문이 더 필요할 때만 그다음 search_knowledge."

/** search_knowledge 의 경계 문장 — 질문 경로 · 앱 AI 의 검색 설명 끝에 붙는다 */
export const SEARCH_BOUNDARY =
  " 상표·특허가 지금 어느 단계인지는 ip_overview, 국가과제의 단계 · 담당 · 마감은 list_grant_decisions 가 먼저다 — 검색은 그 경위(누가 · 언제 · 무엇을 말했나)를 볼 때."

/** 질문 경로의 search_knowledge — 이 경로 전용 정의(각주 번호를 실행에 이어 붙인다) */
export const ROUTE_SEARCH_DECL: GeminiFunctionDeclaration = {
  name: "search_knowledge",
  description:
    "의미 + 키워드 검색. 질문에 가까운 채팅·업무·지식 카드·주간보고·지식재산권·사진(설명) 조각을 돌려준다. 대화 내용·진행 상황·결정을 물으면 먼저 쓴다. types 를 주면 옴니스 코어 대상(연혁 · 국가과제 · 기관 …)도 찾는다." + SEARCH_BOUNDARY,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "검색어. 고유명사(사람·기관·제품)를 포함한다" },
      sources: { type: "array", items: { type: "string", enum: ["TASK", "CHAT_MESSAGE", "OMNIS_CARD", "WEEKLY_REPORT", "IP_CASE", "PHOTO"] }, description: "생략하면 전부" },
      types: TYPES_PROP,
      limit: { type: "integer", description: "기본 8, 최대 20" },
    },
    required: ["query"],
  },
}

/**
 * 질문 경로에 열 수 있는 도구 선언 전부(ASK_TOOL_SELECTION=all 이 싣는 것) — 회귀 시험(scripts/eval-tools.mts)도 이것을 쓴다.
 * 순서: 검색 · 읽기(레지스트리 순) · 미리보기 · ip_overview
 */
export function routeToolDeclarations(omnisTools: readonly { name: string; description: string; inputSchema: unknown }[]): GeminiFunctionDeclaration[] {
  return [
    ROUTE_SEARCH_DECL,
    ...omnisTools.filter((t) => ROUTE_READ_TOOLS.has(t.name)).map((t) => {
      const schema = routeToolSchema(t.name, t.inputSchema as { type: string; properties?: Record<string, unknown>; required?: string[] })
      const hasProps = schema.properties && Object.keys(schema.properties).length > 0
      return { name: t.name, description: t.description, ...(hasProps ? { parameters: schema } : {}) }
    }),
    ...omnisTools.filter((t) => ROUTE_PREVIEW_TOOLS.has(t.name)).map((t) => ({
      name: t.name,
      description: `${t.description} — 이 경로에서는 미리보기만 한다(기록하지 않는다).`,
      parameters: routePreviewSchema(t.inputSchema as { type: string; properties?: Record<string, unknown>; required?: string[] }),
    })),
    { name: "ip_overview", description: IP_OVERVIEW_DESCRIPTION },
  ]
}

/**
 * 「핵심 + 검색」 에서 늘 싣는 도구 — 레지스트리 핵심에, 사실값 질문(주소 · 연락처 · 택배 …)이면 끝까지 찾는 흐름의 도구
 * (거래처 · 세금계산서 · NAS · update_org 미리보기)를 더한다. 검색 상위 N 에 들지 못하면 그 차례를 밟을 수 없어서다(lib/org-fact-fill.ts)
 */
export function routeCore(question: string): ReadonlySet<string> {
  return isFactQuestion(question) ? new Set([...coreSet(), ...FACT_LOOKUP_TOOLS]) : coreSet()
}

/**
 * 도구 라우팅 — 모델이 필요한 자료만 도구로 꺼내 답한다.
 * 검색(search_knowledge)은 여기서 직접 처리한다: 출처 목록에 청크 메타가 필요해서다.
 * 나머지 도구는 MCP 서버(lib/omnis-mcp)의 runTool 을 그대로 쓴다 — 화면과 MCP 가 같은 길.
 */
export async function askOmnisRoute(question: string, userId: string, opts: RouteOptions = {}): Promise<AskResult> {
  const t0 = performance.now()
  await askBudgetGate(userId)
  const mode = toolSelectionMode()
  // 질문 임베딩은 요청 처음에 시작한다 — 도구 고르기와 search_knowledge(같은 글을 찾을 때)가 나눠 쓴다.
  // 사용량 기록은 기다리지 않는다(한도 확인은 먼저 한다). all 이면 고르기에 쓰지 않으므로 시작하지 않는다
  const queryEmbed = mode === "core_search" ? startQueryEmbed(() => embedTexts([question], "RETRIEVAL_QUERY", userId, { recordInBackground: true }).then((v) => v[0])) : undefined
  const { OMNIS_TOOLS, runTool } = await import("@/lib/omnis-mcp")
  // 인턴이면 그 범위 — 도구는 INTERN_TOOLS 만 내놓고, 검색은 인턴 범위로, 옴니스 코어는 보지 않는다
  const principal = await principalFor(userId)
  if (principal.kind === "none") throw new Error("사용자를 찾지 못했습니다")
  const intern = principal.kind === "intern" ? principal.scope : null
  const all = routeToolDeclarations(OMNIS_TOOLS).filter((t) => !intern || internToolAllowed(t.name))
  // 고르기(도구 벡터 · 질문 임베딩)와 사용자 · 권한 읽기를 함께 돌린다
  const [user, selection, audience] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, role: true } }),
    selectRouteTools(question, all, { mode, embed: embedTexts, tenant: currentTenant(), userId, queryEmbed, core: routeCore(question) }),
    // 옴니스 코어 읽기 · 검색은 묻는 사람이 아니라 답을 볼 수 있는 구성원 모두의 교집합으로 본다(답이 여러 사람 앞에 붙는다).
    // 인턴은 코어를 보지 않는다(비활성 viewer)
    intern ? Promise.resolve({ userId, active: false, tokens: new Set<string>() }) : audienceViewer(),
  ])
  if (!user) throw new Error("사용자를 찾지 못했습니다")
  const caller = { userId, name: user.name, role: user.role === "ADMIN" ? ("ADMIN" as const) : ("MEMBER" as const), ip: null, audience: "members" as const, intern }
  const model = opts.model ?? process.env.OMNIS_ASK_MODEL ?? "gemini-3.8-flash"
  const thinking = opts.thinking ?? (model.startsWith("gemini-2.5") ? { budget: 0 } : { level: "low" as const })

  const tools: GeminiFunctionDeclaration[] = selection.tools

  const found = new Map<string, RetrievedChunk>()
  const runOne = async (call: { name: string; args: Record<string, unknown> }): Promise<string> => {
    if (intern && !internToolAllowed(call.name)) return `오류: ${call.name} 은(는) 이 질문 경로에서 쓸 수 없는 도구입니다.`
    if (call.name === "search_knowledge") {
      const q = typeof call.args.query === "string" ? call.args.query : question
      const sources = Array.isArray(call.args.sources)
        ? call.args.sources.filter((s): s is EmbeddingSource => typeof s === "string" && s in SOURCE_LABEL)
        : undefined
      const limit = Math.min(Math.max(Number(call.args.limit) || 8, 1), 20)
      if (!audience.active && !intern) return "비슷한 조각이 없습니다."
      const typed = intern ? { types: undefined, error: undefined } : checkSearchTypes(call.args.types, audience)
      if (typed.error) return `오류: ${typed.error}`
      if (typed.types) await processBeforeSearch()
      // 질문 그대로를 찾으면 고르기에 쓴 질문 벡터를 다시 쓴다(실패했으면 새로 만든다)
      const queryVector =
        queryEmbed && q.trim() === question.trim()
          ? queryEmbed.vector.catch(() => embedTexts([q.trim()], "RETRIEVAL_QUERY", userId).then((v) => v[0]))
          : undefined
      const { chunks } = await retrieveHybrid(q, {
        limit, sources, userId, types: typed.types, visibleTo: [...audience.tokens], queryVector,
        intern: intern ? { userId, scope: intern } : undefined,
      })
      if (chunks.length === 0) return "비슷한 조각이 없습니다."
      // 채팅 글에 원문 바로가기 · 첨부 ID · 이름이 같은 파일을 붙인다. 이 경로의 답은 OmnisQuery 로 남아 여러 사람 앞에
      // 붙을 수 있어(ROUTE_ROOM_PROPS 와 같은 까닭) 참여자 전용 첨부는 싣지 않는다
      const factLine = await sourceFactSuffixes(chunks.filter((c) => c.source === "CHAT_MESSAGE").map((c) => c.sourceId), userId, { publicOnly: true })
      return chunks
        .map((c) => {
          if (!found.has(c.id)) found.set(c.id, c)
          const n = [...found.keys()].indexOf(c.id) + 1
          return `[${n}] ${SOURCE_LABEL[c.source]} · ${c.title}\n${c.content.slice(0, 1500)}` + factLine(c.source === "CHAT_MESSAGE" ? c.sourceId : null)
        })
        .join("\n\n")
    }
    if (call.name === "ip_overview") return (await buildIpOverview()) || "지식재산권 자료가 없습니다."
    // 쓰기 도구는 미리보기만 — confirm 을 늘 지운다
    if (ROUTE_PREVIEW_TOOLS.has(call.name)) {
      const args = { ...call.args }
      delete args.confirm
      const r = await runTool(call.name, args, caller)
      return "error" in r ? `오류: ${r.error}` : `${r.text}${PREVIEW_NOTE}`
    }
    // 내놓지 않은 이름을 모델이 지어 불러도 실행하지 않는다
    if (!ROUTE_READ_TOOLS.has(call.name)) return `오류: ${call.name} 은(는) 이 질문 경로에서 쓸 수 없는 도구입니다.`
    const refused = routeArgsRefusal(call.name, call.args)
    if (refused) return refused
    const r = await runTool(call.name, call.args, caller)
    return "error" in r ? `오류: ${r.error}` : r.text
  }

  // 서울 날짜 · 요일 — UTC 날짜면 서울 0~9시에 하루 어긋나 「오늘」「다음 주」 가 틀린다(list_calendar)
  const today = `${seoulDayLabel(new Date())} · 시간대 Asia/Seoul`
  const history = opts.history ?? []
  const loop = await runGeminiToolLoop(routeSystemPrompt(today, user.name, history.length > 0), question, tools, runOne, {
    model, thinking, endpoint: opts.endpoint ?? "omnisAsk.route", userId, history,
    // 정수 ms — 타이머 값으로 이어진다(lib/tool-loop-guard.ts timerDelayMs 가 한 번 더 막는다)
    deadlineAt: Math.floor(Date.now() - (performance.now() - t0) + (opts.timeBudgetMs ?? ASK_TIME_BUDGET_MS)),
    // 실행당 상한은 두지 않는다 — 사람별 · 회사 예산에서 남은 몫만 본다(작업지시자 결정 2026-12-02)
    budgetLeftKrw: async () => (await budgetLeftFor(userId)).krw,
  })
  // 한도에 가까워 멈췄어도 루프가 찾은 결과로 답을 채워 온다(못 찾은 항목은 「못 찾음」). 빈 답은 도구가 아무것도 못 찾은 경우뿐이다
  const answer = loop.text || "관련 내용을 찾지 못했습니다."

  const sources: AskSource[] = [...found.values()].map((c) => ({
    id: c.id, source: c.source, sourceId: c.sourceId, title: c.title, sourceLabel: SOURCE_LABEL[c.source], similarity: Math.round(c.similarity * 100),
  }))
  const meta: AskMeta = {
    mode: "route", model, calls: loop.calls, usage: loop.usage, ...(loop.wrappedUp ? { wrappedUp: loop.wrappedUp } : {}),
    tools: { selection: selection.mode, offered: tools.length, ...(selection.fallback ? { fallback: selection.fallback } : {}), ms: selection.ms },
    ms: { total: Math.round(performance.now() - t0), llm: loop.llmMs, tools: loop.toolMs }, trace: loop.trace,
  }

  if (opts.dryRun) return { id: "", question, answer, sources, createdAt: new Date(), meta }

  const saved = await prisma.omnisQuery.create({ data: { userId, question, answer, sources: sources as unknown as Prisma.InputJsonValue } })
  await writeActivity({ userId, action: "omnis.asked", entity: "OMNIS_QUERY", entityId: saved.id, title: `질문: ${question}` })
  // 비용이 큰 질문이면 그 당시 상황을 남긴다(기준 ai_budget.bigRunKrw)
  const toolCounts: Record<string, number> = {}
  for (const t of loop.trace) toolCounts[t.tool] = (toolCounts[t.tool] ?? 0) + 1
  await recordBigRun({
    kind: "ask", refId: saved.id, userId, question, model, turns: loop.calls, tools: toolCounts,
    inputTokens: loop.usage.promptTokens, outputTokens: loop.usage.candidateTokens + loop.usage.thinkingTokens, cachedTokens: loop.usage.cachedTokens,
    costKrw: loop.costKrw, ms: meta.ms.total, endReason: loop.wrappedUp ? WRAP_UP_LABEL[loop.wrappedUp.cause] : "답함",
  })
  return { id: saved.id, question: saved.question, answer: saved.answer, sources, createdAt: saved.createdAt, meta }
}

/** 새 질문을 받기 전에 — 사람별 오늘 예산 · 회사 이번 달 예산(lib/ai-budget.ts budgetGate). 닿았으면 한도 오류로 */
async function askBudgetGate(userId: string): Promise<void> {
  const gate = await budgetGate(userId)
  if (gate) throw new GeminiQuotaError(`AI 예산 한도: ${gate.budget.kind}`, gate.error)
}

/** 이전 방식 — 벡터 top-8 + 업무·지식재산권·CRM 전량 요약. OMNIS_ASK_MODE=baseline 일 때만 */
export async function askOmnisBaseline(question: string, userId: string): Promise<AskResult> {
  // 회사 전체 현황을 그대로 싣는 방식이라 인턴에게는 쓰지 않는다 — 인턴 범위로 거르는 도구 경로로
  if (await isIntern(userId)) return askOmnisRoute(question, userId)
  const t0 = performance.now()
  await askBudgetGate(userId)
  // 1. Retrieval — 질문과 유사한 사내 지식 청크 검색
  const chunks = await retrieveContext(question, {
    limit: 8,
    minSimilarity: 0.3,
    userId: userId,
  })

  // 2. 현황 요약 — 업무와 지식재산권 전량을 구조화해 컨텍스트로 제공.
  //    top-K 검색만으로는 "지연된 업무 전부", "등록된 상표 전부" 같은 집계
  //    질문에서 조용히 몇 건이 빠진다.
  const [taskOverview, ipOverview, crmOverview] = await Promise.all([
    buildTaskOverview(),
    buildIpOverview(),
    buildCrmOverview(),
  ])
  const overview = [taskOverview, ipOverview, crmOverview].filter(Boolean).join("\n\n")

  // 3. Generation — 검색 결과 + 현황 요약을 근거로 답변 생성
  const answer = await answerWithOmnis(
    question,
    chunks.map((c) => ({
      title: c.title,
      content: c.content,
      sourceLabel: SOURCE_LABEL[c.source],
    })),
    overview,
    userId
  )

  const sources = chunks.map((c) => ({
    id: c.id,
    source: c.source,
    sourceId: c.sourceId,
    title: c.title,
    sourceLabel: SOURCE_LABEL[c.source],
    similarity: Math.round(c.similarity * 100),
  }))

  // 3. 질문 내역 저장
  const saved = await prisma.omnisQuery.create({
    data: { userId: userId, question, answer, sources },
  })
  await writeActivity({
    userId: userId,
    action: "omnis.asked",
    entity: "OMNIS_QUERY",
    entityId: saved.id,
    title: `질문: ${question}`,
  })

  return {
    id: saved.id, question: saved.question, answer: saved.answer, sources, createdAt: saved.createdAt,
    meta: {
      mode: "baseline", model: "gemini-2.5-flash", calls: 1,
      usage: { promptTokens: 0, candidateTokens: 0, thinkingTokens: 0, cachedTokens: 0 },
      ms: { total: Math.round(performance.now() - t0), llm: 0, tools: 0 }, trace: [],
    },
  }
}
