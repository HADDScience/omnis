/**
 * 사실값 끝까지 찾기 · 찾은 값을 거래처에 남기기(lib/org-fact-fill.ts). 배경: 2026-12-02 「에스에스엘 회사 주소」 — 거래처 주소 칸이 비자 「찾지 못했다」 로 끝냈다.
 * 기관 이름 · 주소는 지어낸 것이다. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { factLookupRule, FACT_LOOKUP_TOOLS, isFactQuestion, orgEmptyFieldsHint, orgFactNote } from "./org-fact-fill"
import { agentInstructions } from "./agent/prompt"
import { routeCore, routeSystemPrompt, routeToolDeclarations, ROUTE_PREVIEW_TOOLS } from "./omnis-ask"
import { OMNIS_TOOLS, TOOLS } from "./omnis-mcp"
import { coreSet, pickRouteTools } from "./ask-tools"
import { planCrmWrite, type CrmOrgRow, type CrmPort } from "./crm-write-rules"
import { toolPolicy } from "./tools/registry"

test("사실값 질문 — 주소 · 연락처 · 택배 · 사업자번호 · 계좌는 잡고, 업무 질문은 잡지 않는다", () => {
  for (const q of ["에스에스엘 회사 주소 알려줘", "에스에스엘 택배 보낼 주소 알려줘", "가나바이오 연락처", "다라연구소 사업자번호 뭐야", "입금 계좌 알려줘", "샘플 어디로 발송해?", "그 회사 담당자 누구야"])
    assert.ok(isFactQuestion(q), q)
  for (const q of ["지연된 업무 뭐 있어?", "이번 주 일정", "애드젤 재고 얼마나 남았어", "상표 출원 어디까지 갔어?"]) assert.ok(!isFactQuestion(q), q)
})

test("규칙 — 두 경로 지시문에 같은 순서(거래처 → 사내 검색 → 세금계산서 → NAS)와 남기기 제안이 들어간다", () => {
  const agent = agentInstructions({ today: "2026-12-02", userName: "시험" })
  const ask = routeSystemPrompt("2026-12-02", "시험")
  for (const [name, text] of [["앱 AI", agent], ["질문 경로", ask]] as const) {
    const at = (s: string) => text.indexOf(s)
    assert.ok(at("1) search_knowledge") > 0, `${name}: 사내 검색`)
    assert.ok(at("1) search_knowledge") < at("2) list_tax_invoices") && at("2) list_tax_invoices") < at("3) search_nas"), `${name}: 순서`)
    assert.match(text, /바로 「없다」「찾지 못했다」 고 답하지 마세요/, name)
    assert.match(text, /어디까지 봤는지/, name)
    assert.match(text, /택배 · 우편 · 발송/, name)
    assert.match(text, /주소가 여럿 나오면 하나만 고르지 말고 전부/, name)
    assert.match(text, /update_org/, name)
    assert.match(text, /evidence/, name)
  }
  assert.match(factLookupRule("agent"), /확인 카드/)
  assert.match(factLookupRule("agent"), /먼저 답\(값 · 근거\)을 다 쓴 다음, 맨 마지막에 update_org/)
  assert.match(factLookupRule("ask"), /주소는 한 곳에서 찾았어도 2\) · 3\) 을 마저 보세요/)
  assert.match(factLookupRule("ask"), /미리보기/)
  // 앱 AI 의 「묻기만 했으면 쓰기 도구를 부르지 마세요」 와 부딪히지 않게 예외를 밝힌다
  assert.match(agent, /예외는 하나 — 아래 사실값 질문/)
})

test("질문 경로 「핵심 + 검색」 — 사실값 질문이면 찾는 흐름의 도구를 늘 싣는다", () => {
  const all = routeToolDeclarations(OMNIS_TOOLS)
  const offered = new Set(all.map((t) => t.name))
  for (const n of FACT_LOOKUP_TOOLS) assert.ok(offered.has(n), `${n} 가 질문 경로 선언에 없다`)
  assert.ok(ROUTE_PREVIEW_TOOLS.has("update_org"), "update_org 는 질문 경로에서 미리보기")
  assert.equal(toolPolicy("update_org")?.agent, "write", "앱 AI 에서는 확인 카드")

  // 검색 순위가 엉뚱해도(사실값 도구가 하나도 상위에 없어도) 실린다
  const unrelated = all.map((t) => t.name).filter((n) => !(FACT_LOOKUP_TOOLS as readonly string[]).includes(n)).reverse()
  const picked = new Set(pickRouteTools(all, routeCore("에스에스엘 택배 보낼 주소 알려줘"), unrelated).map((t) => t.name))
  for (const n of FACT_LOOKUP_TOOLS) assert.ok(picked.has(n), `사실값 질문에 ${n} 가 빠졌다`)
  // 사실값 질문이 아니면 핵심은 그대로
  assert.deepEqual([...routeCore("지연된 업무 뭐 있어?")].sort(), [...coreSet()].sort())
})

test("find_org — 빈 칸을 드러내 다른 곳을 찾게 한다", () => {
  const hint = orgEmptyFieldsHint({ address: null, bizRegNo: null, note: null }, 0)
  assert.match(hint, /비어 있는 칸: 주소 · 사업자번호 · 담당자/)
  assert.match(hint, /search_knowledge.*list_tax_invoices.*search_nas/)
  assert.equal(orgEmptyFieldsHint({ address: "서울", bizRegNo: "123-45-67890" }, 2), "")
  assert.match(orgEmptyFieldsHint({ address: " ", bizRegNo: "1" }, 1), /비어 있는 칸: 주소 —/)
})

test("orgFactNote — 기존 비고는 그대로 두고 덧붙인다, 같은 줄은 두 번 붙이지 않는다", () => {
  const ev = "사진 — 8/4 카톡 캡처(서울사무소) · NAS /과제/견적서.pdf"
  const a = orgFactNote("기존 메모", { add: "본사: 경기 성남시 가상로 1", evidence: ev, filled: ["주소"], today: "2026-12-02" })
  assert.equal(a, `기존 메모\n본사: 경기 성남시 가상로 1\n근거(주소 · 비고 추가, 2026-12-02 옴니스가 찾음): ${ev}`)
  assert.equal(orgFactNote(a, { add: "본사: 경기 성남시 가상로 1", evidence: ev, filled: ["주소"], today: "2026-12-02" }), null, "같은 제안을 다시 확인해도 그대로")
  assert.equal(orgFactNote(null, { evidence: ev, filled: ["주소"], today: "2026-12-02" }), `근거(주소, 2026-12-02 옴니스가 찾음): ${ev}`)
  assert.equal(orgFactNote("x", { today: "2026-12-02" }), null, "덧붙일 것이 없으면 비고를 건드리지 않는다")
  assert.ok((orgFactNote("a".repeat(1990), { add: "b".repeat(50), today: "2026-12-02" }) ?? "").length <= 2000)
})

const ORGS: CrmOrgRow[] = [
  { id: "o-1", code: "ORG201", name: "가상바이오", type: "COMPANY", address: null, note: "견적 담당 바뀜", billingOrgId: null },
]
const port = { orgs: async () => ORGS } as unknown as CrmPort
const NOW = new Date("2026-12-02T03:00:00Z")

test("update_org — 찾은 주소를 address 로, 다른 주소 · 근거는 비고 뒤에(전 → 뒤 카드 · 미리보기)", async () => {
  const p = await planCrmWrite("update_org", {
    org: "ORG201",
    address: "서울 가상구 가상로 7 B1(서울사무소)",
    note_add: "본사: 경기 성남시 가상로 1",
    evidence: "사진 — 8/4 대표님 카톡 캡처 · NAS /HADD Science/과제/최종제출/견적서.pdf",
  }, port, NOW)
  assert.equal(p.problem, undefined)
  const note = "견적 담당 바뀜\n본사: 경기 성남시 가상로 1\n근거(주소 · 비고 추가, 2026-12-02 옴니스가 찾음): 사진 — 8/4 대표님 카톡 캡처 · NAS /HADD Science/과제/최종제출/견적서.pdf"
  assert.deepEqual(p.changes, [
    { label: "주소", before: "(없음)", after: "서울 가상구 가상로 7 B1(서울사무소)" },
    { label: "비고", before: "견적 담당 바뀜", after: note },
  ])
  assert.deepEqual(p.op, { kind: "updateOrg", id: "o-1", input: { address: "서울 가상구 가상로 7 B1(서울사무소)", note } })
  // 근거만 주면 비고에만 붙는다
  const only = await planCrmWrite("update_org", { org: "ORG201", evidence: "NAS /a.pdf" }, port, NOW)
  assert.deepEqual(only.op, { kind: "updateOrg", id: "o-1", input: { note: "견적 담당 바뀜\n근거(값, 2026-12-02 옴니스가 찾음): NAS /a.pdf" } })
})

test("update_org 스키마 — MCP 에 note_add · evidence 가 있고 설명이 남기기를 안내한다", () => {
  const t = TOOLS.find((x) => x.name === "update_org")!
  const props = (t.inputSchema as { properties: Record<string, unknown> }).properties
  assert.ok("note_add" in props && "evidence" in props && "confirm" in props)
  assert.match(t.description, /evidence/)
})
