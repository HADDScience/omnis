// run_action · propose_object(P10) — 음성 권한 · 확인을 건너뛰지 않음 · 기존 도구와 같은 호출. 실행: pnpm test:unit(DB 없이)
// 실제 DB 에서 같은 행이 나오는지는 tests/feature/mcp-run-action.spec.ts 가 본다.
import { test } from "node:test"
import assert from "node:assert/strict"
import { EXTERNAL_VIEWER, viewerFrom, type Viewer } from "../objects/access"
import { ACTION_ARGS, argsOf, entriesOf, needsId, type ArgTarget } from "../objects/action-map"
import { defineType, type TypeDef } from "../objects/define"
import { OBJECT_TYPES, OPTION_SET_MAP } from "../objects/index"
import type { NewProposal } from "../objects/proposal-store"
import type { SourceMessage } from "../objects/propose"
import { TOOLS, type Caller } from "../omnis-mcp"
import { runPlanned, type WritePlan } from "./planned"
import { planPropose, planRunAction, type ActionDeps, type ProposeDeps } from "./plan-object-write"
import { toolPolicy } from "./registry"

const caller: Caller = { userId: "u1", name: "시험", role: "MEMBER", ip: null, intern: null }
const askCaller: Caller = { ...caller, audience: "members" }
const member = viewerFrom({ userId: "u1", active: true, admin: false, ip: false, hr: false, roomIds: [] })
const inX = viewerFrom({ userId: "u2", active: true, admin: false, ip: false, hr: false, roomIds: ["X"] })
const retired = viewerFrom({ userId: "u3", active: false, admin: true, ip: true, hr: true, roomIds: ["X"] })

const schemaOf = (tool: string) => {
  const t = TOOLS.find((x) => x.name === tool)
  assert.ok(t, tool)
  return t.inputSchema as { properties: Record<string, { type?: string; enum?: string[] }>; required?: string[] }
}

// ─── run_action ───

const ipType = defineType({
  key: "t_ip", label: "지식재산권 시험", storage: "table", backing: "public.T", llmDescription: "시험", examples: [{ text: "시험" }],
  visibilityPolicy: "fixed", visibilityFixed: ["group:ip"],
  fields: [{ key: "name", label: "이름", dataType: "text", frame: "title", column: "name" }],
  actions: [{ key: "save", label: "고치기", kind: "update", tool: "update_org", risk: "write" }],
})
const ROWS: Record<string, Record<string, unknown>> = {
  "record:r-pub": { id: "r-pub", title: "공개 ZQ-PUB", visibility: "PUBLIC" },
  "record:r-int": { id: "r-int", title: "대외비 ZQ-INT", visibility: "INTERNAL" },
  "org:o-1": { id: "o-1", code: "ORG001", name: "기관" },
  "quote:q-1": { id: "q-1", code: "HADD1" },
  "t_ip:i-1": { id: "i-1", name: "ZQ-IP" },
  "stock_move:sm-1": { id: "sm-1", note: "입고" },
  "tax_invoice:ti-1": { id: "ti-1", approvalNo: "2026-ZQ" },
  "payment:pm-1": { id: "pm-1", note: "입금" },
  "ip_progress:ipp-1": { id: "ipp-1", stage: "의견제출통지 ZQ-IPP" },
}
const ipMember = viewerFrom({ userId: "u4", active: true, admin: false, ip: true, hr: false, roomIds: [] })

function actionRig(viewer: Viewer, problem?: string) {
  const runs: { tool: string; args: Record<string, unknown>; caller: Caller }[] = []
  const previews: { tool: string; args: Record<string, unknown>; caller: Caller }[] = []
  const deps: ActionDeps = {
    types: [...OBJECT_TYPES, ipType],
    store: { get: async (def: TypeDef, id: string) => ROWS[`${def.key}:${id}`] ?? null } as ActionDeps["store"],
    viewer: async () => viewer,
    schema: async (tool) => schemaOf(tool).properties,
    preview: async (tool, args, c): Promise<WritePlan> => {
      previews.push({ tool, args, caller: c })
      return { title: "미리보기", target: tool, changes: [{ label: "값", before: "1", after: "2" }], risk: "따라오는 일", ...(problem ? { problem } : {}) }
    },
    run: async (tool, args, c) => (runs.push({ tool, args, caller: c }), { text: "도구의 글" }),
  }
  const call = (args: Record<string, unknown>, c = caller) => runPlanned(planRunAction(deps), args, c)
  return { call, runs, previews }
}

test("run_action — confirm 이 없거나 글자 \"true\" 면 쓰지 않고 감싼 도구의 미리보기만", async () => {
  const rig = actionRig(member)
  for (const confirm of [undefined, false, "true", 1]) {
    const r = await rig.call({ type: "record", action: "save", input: [{ field: "title", value: "가" }], confirm })
    assert.ok("text" in r && r.text.includes("아직 쓰지 않았습니다") && r.text.includes("값: 1 → 2"))
  }
  assert.equal(rig.runs.length, 0)
})

test("run_action — 확인하면 감싼 도구를 같은 인자 · 같은 사람으로 한 번 부르고, 그 글을 그대로 돌려준다", async () => {
  const cases: [Record<string, unknown>, string, Record<string, unknown>][] = [
    [{ type: "record", action: "save", input: [{ field: "title", value: "가" }, { field: "kind", value: "award" }, { field: "starts_on", value: "2026-01-02" }, { field: "funding", value: "1000" }] }, "save_company_record", { title: "가", kind: "AWARD", starts_on: "2026-01-02", funding_krw: "1000" }],
    [{ type: "record", action: "save", input: { id: "r-int", note: "메모" } }, "save_company_record", { record_id: "r-int", note: "메모" }],
    [{ type: "record", action: "delete", input: { id: "r-pub" } }, "delete_company_record", { record_id: "r-pub" }],
    [{ type: "org", action: "update", input: { id: "o-1", type: "university" } }, "update_org", { org: "ORG001", org_type: "UNIVERSITY", confirm: true }],
    [{ type: "quote", action: "create", input: { org: "o-1", quoted_at: "2026-12-01", discount: "1,000", items: '[{"product_id":"P1","quantity":2}]' } }, "create_quote", { org: "ORG001", date: "2026-12-01", discount: 1000, items: [{ product_id: "P1", quantity: 2 }], confirm: true }],
    [{ type: "sample", action: "create", input: { org: "이름으로 준 기관", create_org: "true" } }, "record_sample", { org: "이름으로 준 기관", create_org: true, confirm: true }],
  ]
  for (const [args, tool, want] of cases) {
    const rig = actionRig(member)
    const r = await rig.call({ ...args, confirm: true })
    assert.deepEqual(r, { text: "도구의 글" }, tool)
    assert.deepEqual(rig.runs, [{ tool, args: want, caller }], tool)
    // 미리보기는 confirm 을 받지 않는다
    assert.equal("confirm" in rig.previews[0].args, false, tool)
  }
})

test("run_action — 감싼 도구가 막은 것은 confirm 이 있어도 실행하지 않는다", async () => {
  const rig = actionRig(member, "권한이 없습니다")
  assert.deepEqual(await rig.call({ type: "org", action: "create", input: { name: "가" }, confirm: true }), { error: "권한이 없습니다" })
  assert.equal(rig.runs.length, 0)
})

test("run_action — input 에 confirm · guide · 모르는 칸 · 읽기 전용 칸을 넣을 수 없다", async () => {
  for (const key of ["confirm", "guide", "record_id", "dedupe_key", "category", "nope"]) {
    const rig = actionRig(member)
    const r = await rig.call({ type: "record", action: "save", input: [{ field: key, value: "true" }], confirm: true })
    assert.ok("error" in r && r.error.includes(key), key)
    assert.equal(rig.runs.length, 0, key)
  }
})

test("run_action — 틀린 값 · 빠진 id · 겹친 칸은 거절", async () => {
  const bad: Record<string, unknown>[] = [
    { type: "record", action: "save", input: { kind: "nope" } },
    { type: "quote", action: "create", input: { org: "o-1", discount: "많이" } },
    { type: "quote", action: "create", input: { org: "o-1", status: "done" } }, // create_quote 는 작성중 · 발송만 받는다
    { type: "record", action: "delete" },
    { type: "record", action: "save", input: [{ field: "title", value: "가" }, { field: "title", value: "나" }] },
    { type: "record", action: "save", input: "title=가" },
    { type: "record", action: "nope" },
  ]
  for (const args of bad) {
    const rig = actionRig(member)
    assert.ok("error" in (await rig.call({ ...args, confirm: true })), JSON.stringify(args))
    assert.equal(rig.runs.length, 0)
  }
})

test("음성 권한 — run_action: 퇴사자 · 외부 경로 · 유형을 못 보는 사람은 없는 것과 같은 말만 듣고, 실행도 미리보기도 없다", async () => {
  const cases: [string, Viewer, Record<string, unknown>][] = [
    ["퇴사자", retired, { type: "record", action: "save", input: { id: "r-pub", title: "가" } }],
    ["외부 경로 · 대외비 행", EXTERNAL_VIEWER, { type: "record", action: "save", input: { id: "r-int", title: "가" } }],
    ["외부 경로 · 대외비 지우기", EXTERNAL_VIEWER, { type: "record", action: "delete", input: { id: "r-int" } }],
    ["IP 비구성원", member, { type: "t_ip", action: "save", input: { id: "i-1" } }],
    ["없는 행", member, { type: "record", action: "delete", input: { id: "nope" } }],
  ]
  for (const [who, viewer, args] of cases) {
    const rig = actionRig(viewer)
    const r = await rig.call({ ...args, confirm: true })
    assert.ok("error" in r && !r.error.includes("ZQ-"), who)
    assert.equal(rig.runs.length + rig.previews.length, 0, who)
  }
  const a = await actionRig(member).call({ type: "t_ip", action: "save" })
  const b = await actionRig(member).call({ type: "t_none", action: "save" })
  assert.deepEqual(a, b)
})

test("질문 경로 — 감싼 도구가 미리보기로 열린 동작만, 지우기는 없고, confirm 이 와도 쓰지 않는다", async () => {
  const rig = actionRig(member)
  const ok = await rig.call({ type: "org", action: "create", input: { name: "가" } }, askCaller)
  assert.ok("text" in ok && ok.text.includes("아직 쓰지 않았습니다"))
  // 미리보기도 질문 경로의 caller(좁힌 권한)로
  assert.equal(rig.previews[0].caller.audience, "members")
  assert.ok("error" in (await rig.call({ type: "org", action: "create", input: { name: "가" }, confirm: true }, askCaller)))
  for (const [type, action, id] of [["record", "save", "r-pub"], ["record", "delete", "r-pub"], ["quote", "delete", "q-1"], ["card", "save", ""]])
    assert.ok("error" in (await rig.call({ type, action, input: id ? { id } : { title: "가" } }, askCaller)), `${type}.${action}`)
  assert.equal(rig.runs.length, 0)
  assert.equal(rig.previews.length, 2)
})

// ─── 장부(P10) ───

test("장부 — 확인하면 감싼 도구를 기존 도구와 같은 인자로 부른다(같은 입력 → 같은 호출)", async () => {
  const cases: [Viewer, Record<string, unknown>, string, Record<string, unknown>][] = [
    [member, { type: "stock_move", action: "record", input: { product: "P1", mode: "in", quantity: "3", moved_at: "2026-12-01", note: "원료 입고" } }, "record_stock", { product_id: "P1", mode: "in", quantity: 3, date: "2026-12-01", note: "원료 입고", confirm: true }],
    [member, { type: "stock_move", action: "record", input: { product: "P2", mode: "count", quantity: "7.5", concentration_pct: "2" } }, "record_stock", { product_id: "P2", mode: "count", quantity: 7.5, concentration: 2, confirm: true }],
    [member, { type: "stock_move", action: "delete", input: { id: "sm-1" } }, "delete_stock_move", { move_id: "sm-1", confirm: true }],
    [member, { type: "payment", action: "record", input: { invoice: "ti-1", amount: "1,100,000", paid_on: "2026-12-02", note: "입금자" } }, "record_payment", { invoice_id: "ti-1", amount: 1100000, date: "2026-12-02", note: "입금자", confirm: true }],
    [member, { type: "payment", action: "settle", input: { invoice_ids: '["ti-1"]' } }, "settle_payments", { invoice_ids: ["ti-1"], confirm: true }],
    [member, { type: "payment", action: "delete", input: { id: "pm-1" } }, "delete_payment", { payment_id: "pm-1", confirm: true }],
    [member, { type: "tax_invoice", action: "link", input: { id: "ti-1", quote: "q-1" } }, "link_tax_invoice", { invoice_id: "ti-1", quote_id: "q-1", confirm: true }],
    [member, { type: "tax_invoice", action: "link", input: { id: "ti-1", quote: "" } }, "link_tax_invoice", { invoice_id: "ti-1", quote_id: "", confirm: true }],
    [member, { type: "tax_invoice", action: "import", input: { file: "f-1", accept_vision: "true" } }, "import_tax_invoice", { file: "f-1", accept_vision: true, confirm: true }],
    [member, { type: "tax_invoice", action: "delete", input: { id: "ti-1" } }, "delete_tax_invoice", { invoice_id: "ti-1", confirm: true }],
    // add_progress 는 MCP 에서 바로 쓰는 도구(confirm 칸 없음) — confirm 은 run_action 만 받고, 확인 코드(guide)는 그대로 넘긴다
    [ipMember, { type: "ip_progress", action: "add", input: { occurred_on: "2026-12-03", entity_kind: "trademark", entity_id: "TM-1", event: "의견제출통지", next_turn: "us", guide: "G-1" } }, "add_progress", { date: "2026-12-03", entityKind: "trademark", entityId: "TM-1", event: "의견제출통지", nextTurn: "us", guide: "G-1" }],
    [ipMember, { type: "ip_progress", action: "turn", input: { id: "ipp-1", next_turn: "firm", due_on: "2026-12-31" } }, "ip_progress_edit", { id: "ipp-1", next_turn: "firm", due_on: "2026-12-31", action: "turn", confirm: true }],
    [ipMember, { type: "ip_progress", action: "delete", input: { id: "ipp-1" } }, "ip_progress_edit", { id: "ipp-1", action: "delete", confirm: true }],
  ]
  for (const [viewer, args, tool, want] of cases) {
    const rig = actionRig(viewer)
    const r = await rig.call({ ...args, confirm: true })
    assert.deepEqual(r, { text: "도구의 글" }, `${tool} ${JSON.stringify(args)}`)
    assert.deepEqual(rig.runs, [{ tool, args: want, caller }], tool)
  }
})

test("장부 — 도구가 여러 동작을 맡는 자리(action)는 입력으로 바꿀 수 없다", async () => {
  const rig = actionRig(ipMember)
  const r = await rig.call({ type: "ip_progress", action: "turn", input: { id: "ipp-1", action: "delete" }, confirm: true })
  assert.ok("error" in r && r.error.includes("action"))
  assert.equal(rig.runs.length, 0)
})

test("장부 — 질문 경로: 적기 · 잇기는 미리보기만, 지우기는 열리지 않는다(confirm 이 와도 쓰지 않는다)", async () => {
  const rig = actionRig(member)
  const ok = await rig.call({ type: "stock_move", action: "record", input: { product: "P1", mode: "in", quantity: "1" } }, askCaller)
  assert.ok("text" in ok && ok.text.includes("아직 쓰지 않았습니다"))
  assert.ok("error" in (await rig.call({ type: "stock_move", action: "record", input: { product: "P1", mode: "in", quantity: "1" }, confirm: true }, askCaller)))
  for (const [type, action, id] of [["stock_move", "delete", "sm-1"], ["payment", "delete", "pm-1"], ["tax_invoice", "delete", "ti-1"]]) {
    const r = await rig.call({ type, action, input: { id }, confirm: true }, askCaller)
    assert.ok("error" in r && /쓸 수 없는 동작/.test(r.error) && !r.error.includes("delete"), `${type}.${action}`)
  }
  assert.equal(rig.runs.length, 0)
})

test("음성 권한 — 지식재산권 비구성원은 ip_progress 를 없는 유형과 같은 말로 듣고, 미리보기도 없다", async () => {
  const rig = actionRig(member)
  const a = await rig.call({ type: "ip_progress", action: "turn", input: { id: "ipp-1", next_turn: "us" }, confirm: true })
  const b = await rig.call({ type: "no_type", action: "turn", input: { id: "ipp-1", next_turn: "us" }, confirm: true })
  assert.ok("error" in a && "error" in b && a.error.replace("ip_progress", "?") === b.error.replace("no_type", "?"))
  assert.equal(rig.runs.length + rig.previews.length, 0)
})

// ─── 이름표(argMap) ───

test("argMap — 등록한 동작마다 있고, 인자 · 선택지 · 필수 인자가 기존 도구와 맞는다", () => {
  for (const t of OBJECT_TYPES)
    for (const a of t.actions) {
      const at = `${t.key}.${a.key}`
      const m = argsOf(t.key, a.key)
      assert.ok(m, `${at}: argMap 이 없다`)
      const s = schemaOf(a.tool)
      const argName = (x: ArgTarget) => (typeof x === "string" ? x : x.arg)
      const args = [...(m.id ? [argName(m.id)] : []), ...Object.values(m.fields ?? {}).map(argName), ...(m.extra ?? []), ...Object.keys(m.fixed ?? {})]
      // 늘 같은 값으로 넘기는 인자는 도구의 enum 안이어야 한다
      for (const [k, v] of Object.entries(m.fixed ?? {})) assert.ok(!s.properties[k]?.enum || s.properties[k].enum!.includes(v), `${at}: ${k}=${v}`)
      for (const x of args) assert.ok(x in s.properties, `${at}: ${a.tool} 에 ${x} 가 없다`)
      assert.equal(new Set(args).size, args.length, `${at}: 인자가 겹친다`)
      assert.ok(!args.includes("confirm"), `${at}: confirm 은 바깥에서만`)
      for (const r of s.required ?? []) assert.ok(args.includes(r), `${at}: 필수 ${r} 를 넣을 길이 없다`)
      for (const [k, x] of Object.entries(m.fields ?? {})) {
        const f = t.fields.find((y) => y.key === k)
        assert.ok(f && !f.readOnly, `${at}.${k}: 없는 칸이거나 읽기 전용`)
        assert.ok(!m.extra?.includes(k), `${at}.${k}: 칸과 extra 가 겹친다`)
        const en = s.properties[argName(x)].enum
        if (f.optionSetKey && en) {
          const legacy = OPTION_SET_MAP.get(f.optionSetKey)!.options.map((o) => o.legacyValue)
          for (const e of en) assert.ok(legacy.includes(e), `${at}.${k}: ${e} 가 선택지에 없다`)
        }
      }
      if (a.kind === "delete" || a.kind === "update") assert.ok(needsId(a, m), `${at}: id 를 요구하지 않는다`)
      // 지식재산권 도구를 감싸면 read_guide 확인 코드(guide)를 넣을 길이 있어야 한다
      if (toolPolicy(a.tool)?.ip) assert.ok(m.extra?.includes("guide"), `${at}: guide`)
    }
  for (const [type, acts] of Object.entries(ACTION_ARGS))
    for (const k of Object.keys(acts)) assert.ok(OBJECT_TYPES.find((t) => t.key === type)?.actions.some((a) => a.key === k), `${type}.${k}: 정의에 없는 동작`)
})

test("칸 목록 — 목록 · 객체 둘 다, 겹치거나 모양이 다르면 오류", () => {
  assert.deepEqual(entriesOf([{ field: "a", value: "1" }]), [["a", "1"]])
  assert.deepEqual(entriesOf({ a: "1" }), [["a", "1"]])
  assert.deepEqual(entriesOf(undefined), [])
  for (const x of ["a", 1, [1], [{ field: "a" }]]) assert.ok("error" in (entriesOf(x) as object), JSON.stringify(x))
})

// ─── propose_object ───

const MSG = (id: string, room: { id: string; kind: string }, content: string, usable = true): SourceMessage => ({ id, room, content, usable, createdAt: new Date("2026-11-30T01:00:00Z"), author: "가나다", task: null })
const company = { id: "default-room", kind: "COMPANY" }
const MESSAGES = [
  MSG("m-pub", company, "오늘 시험기관 혁신상을\n받았습니다"),
  MSG("m-room", { id: "X", kind: "GROUP" }, "방X 비밀 ZQ-ROOM 시험대회 대상 받음"),
  MSG("m-ai", company, "AI 가 쓴 글 시험기관 혁신상", false),
]
const RECORD = [{ field: "title", value: "시험기관 혁신상 수상" }, { field: "kind", value: "award" }, { field: "starts_on", value: "2026-11-30" }]
const EV = (sourceId: string, quote: string, sourceKind = "chat_message") => [{ sourceKind, sourceId, quote }]

function proposeRig(viewer: Viewer, over: Partial<ProposeDeps> = {}) {
  const made: NewProposal[] = []
  const deps: ProposeDeps = {
    types: OBJECT_TYPES,
    viewer: async () => viewer,
    load: async (ids) => MESSAGES.filter((m) => ids.includes(m.id)),
    recordContext: async () => ({ known: [], secrets: [] }),
    category: async (name) => (name === "제품·기술" ? { id: "cat-1", name } : null),
    create: async (p) => (made.push(p), { id: "p-1" }),
    ...over,
  }
  const call = (args: Record<string, unknown>, confirm: unknown = true) => runPlanned(planPropose(deps), { type: "record", op: "create", fields: RECORD, ...args, confirm }, caller)
  return { call, made }
}

test("propose_object — confirm 이 없으면 만들지 않고, 있으면 확인 대기 제안 하나만", async () => {
  const rig = proposeRig(member)
  const p = await rig.call({ evidence: EV("m-pub", "시험기관 혁신상을 받았습니다") }, false)
  assert.ok("text" in p && p.text.includes("아직 쓰지 않았습니다"))
  assert.equal(rig.made.length, 0)
  const r = await rig.call({ evidence: EV("m-pub", "시험기관 혁신상을 받았습니다") })
  assert.ok("text" in r && r.text.includes("proposal=p-1"))
  assert.equal(rig.made.length, 1)
  const m = rig.made[0]
  assert.equal(m.op, "create")
  assert.equal(m.status, undefined) // 저장소 기본 pending
  assert.equal(m.trigger, "propose_object")
  assert.deepEqual(m.payload, { title: "시험기관 혁신상 수상", kind: "award", grade: "general", confidential: false, starts_on: "2026-11-30", period_raw: null, organizer: null })
  // 인용은 서버가 찾은 원문과 좌표(줄바꿈 그대로)
  assert.equal(m.evidence[0].quote, "시험기관 혁신상을\n받았습니다")
  assert.deepEqual(m.evidence[0].visibility, ["internal"])
})

test("propose_object — 원문에 없는 인용 · 짧은 인용 · 근거 없음 · 하나라도 어긋남은 만들지 않는다", async () => {
  for (const evidence of [undefined, [], EV("m-pub", "대통령상을 받았습니다"), EV("m-pub", "혁신상"), [...EV("m-pub", "시험기관 혁신상을"), ...EV("m-pub", "없는 구절입니다")], Array(6).fill(EV("m-pub", "시험기관 혁신상을")[0])]) {
    const rig = proposeRig(member)
    assert.ok("error" in (await rig.call({ evidence })), JSON.stringify(evidence))
    assert.equal(rig.made.length, 0)
  }
})

test("음성 권한 — propose_object: 못 보는 방 글은 인용이 맞아도 틀려도 없는 글과 같은 말, AI 글 · 퇴사자도 거절", async () => {
  const rig = proposeRig(member)
  const hit = await rig.call({ evidence: EV("m-room", "시험대회 대상 받음") })
  const miss = await rig.call({ evidence: EV("m-room", "아무 말이나 적음") })
  const none = await rig.call({ evidence: EV("m-none", "아무 말이나 적음") })
  assert.deepEqual(hit, miss)
  assert.ok("error" in hit && "error" in none && hit.error.replace("m-room", "") === none.error.replace("m-none", ""))
  assert.ok("error" in (await rig.call({ evidence: EV("m-ai", "시험기관 혁신상") })))
  assert.ok("error" in (await proposeRig(retired).call({ evidence: EV("m-pub", "시험기관 혁신상을") })))
  assert.equal(rig.made.length, 0)
})

test("propose_object — 방 근거면 그 방 범위가 붙는다", async () => {
  const rig = proposeRig(inX)
  const p = await rig.call({ evidence: EV("m-room", "시험대회 대상 받음") }, false)
  assert.ok("text" in p && p.text.includes("일부 구성원만"))
  await rig.call({ evidence: EV("m-room", "시험대회 대상 받음") })
  assert.deepEqual(rig.made[0].evidence[0].visibility, ["internal", "room:X"])
})

test("propose_object — 있는 연혁을 고치는 제안 · 파일(NAS 엑셀) · 이식 행 근거는 받지 않는다(기준은 옴니스)", async () => {
  const rig = proposeRig(member)
  assert.ok("error" in (await rig.call({ op: "update", id: "r-pub", evidence: EV("m-pub", "시험기관 혁신상을") })))
  for (const kind of ["file", "import_row"]) assert.ok("error" in (await rig.call({ evidence: EV("m-pub", "시험기관 혁신상을", kind) })))
  assert.ok("error" in (await rig.call({ fields: [...RECORD, { field: "dedupe_key", value: "x" }], evidence: EV("m-pub", "시험기관 혁신상을") })))
  assert.ok("error" in (await rig.call({ type: "org", evidence: EV("m-pub", "시험기관 혁신상을") })))
  assert.equal(rig.made.length, 0)
})

test("propose_object — 같은 사건이면 거절, 비밀 표시가 있으면 대외비로 좁힌다", async () => {
  const dup = proposeRig(member, { recordContext: async () => ({ known: [{ title: "시험기관 혁신상 수상", date: new Date("2026-11-30T00:00:00Z"), kind: "AWARD" }], secrets: [] }) })
  assert.ok("error" in (await dup.call({ evidence: EV("m-pub", "시험기관 혁신상을") })))
  assert.equal(dup.made.length, 0)
  const sec = proposeRig(member, { recordContext: async () => ({ known: [], secrets: [{ text: "시험기관 혁신상은 아직 비밀", task: null }] }) })
  await sec.call({ evidence: EV("m-pub", "시험기관 혁신상을") })
  assert.equal(sec.made[0].payload.confidential, true)
})

test("propose_object — 새 카드는 분류가 있어야 하고 근거 목록이 붙는다", async () => {
  const card = (category: string) => [{ field: "title", value: "카드" }, { field: "category", value: category }, { field: "content", value: "본문" }]
  const rig = proposeRig(member)
  assert.ok("error" in (await rig.call({ type: "card", fields: card("없는 분류"), evidence: EV("m-pub", "시험기관 혁신상을") })))
  await rig.call({ type: "card", fields: card("제품·기술"), evidence: EV("m-pub", "시험기관 혁신상을") })
  assert.equal(rig.made.length, 1)
  assert.equal(rig.made[0].payload.category, "cat-1")
  assert.deepEqual((rig.made[0].payload.source_refs as { id: string }[]).map((s) => s.id), ["m-pub"])
})

// ─── 노출 ───

test("노출 — 둘 다 confirm 으로 확인하고, propose_object 는 질문 경로에 없다", () => {
  for (const n of ["propose_object", "run_action"]) {
    assert.equal(toolPolicy(n)?.confirm, "param")
    assert.equal(toolPolicy(n)?.agent, "write")
    assert.deepEqual(toolPolicy(n)?.agentDropProps, ["confirm"])
  }
  assert.equal(toolPolicy("propose_object")?.ask, false)
  assert.equal(toolPolicy("run_action")?.ask, "preview")
})
