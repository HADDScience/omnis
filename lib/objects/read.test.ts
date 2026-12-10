// 옴니스 코어 일반 읽기(describe_type · list_objects · get_object) + 음성 권한 시험 — 「이 사람에게는 안 보여야 한다」.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §2-4. 실행: pnpm test:unit(DB 없이 메모리 저장소로)
// 실제 DB · runTool 경로는 scripts/verify-object-read.ts(로컬 스냅숏)가 같은 것을 본다.
//
// 시험은 건수만 보지 않는다 — 응답 본문에 심어 둔 고유 문자열(ZQ-…)이 없는지 본다. 요약 · 이웃 · 이력 · 근거로 새는 것을 잡는다.
import { test } from "node:test"
import assert from "node:assert/strict"
import { defineType, type TypeDef } from "./define"
import { OBJECT_TYPES, OPTION_SET_MAP } from "./index"
import { EXTERNAL_VIEWER, viewerFrom, type Viewer } from "./access"
import { browseDetail, browseFields, browseList, browseTypes, describeType, getObject, getRow, listObjects, queryRows, toColumnFilters, type EvidenceRow, type ObjectQuery, type ObjectStore, type RevisionRow, type Row } from "./read"
import { nullableColumn, prismaArgs } from "./store"
import { recordType } from "./types/record"
import { grantDecisionType } from "./types/grant-decision"
import { orgType } from "./types/org"

// ─── 시험 전용 유형 — 범위가 있는 유형(2순위 · 장부 유형이 등록되면 생길 꼴) ───
const secretType = (key: string, label: string, tokens: string[]): TypeDef =>
  defineType({
    key,
    label,
    storage: "table",
    backing: `public.T_${key}`,
    llmDescription: `${label} 시험 유형`,
    examples: [{ text: "시험" }],
    visibilityPolicy: "fixed",
    visibilityFixed: tokens,
    fields: [{ key: "name", label: "이름", dataType: "text", frame: "title", column: "name", filterable: true }],
    actions: [],
  })
const ipSecret = secretType("t_ip_secret", "지식재산권 시험", ["group:ip"])
const hrSecret = secretType("t_hr_secret", "지원자 시험", ["group:hr"])
const adminSecret = secretType("t_admin_secret", "관리 설정 시험", ["group:admin"])
const roomNote = secretType("t_room_note", "방 지식 시험", ["room:X"])
const linker = defineType({
  key: "t_linker",
  label: "연결 시험",
  storage: "table",
  backing: "public.T_linker",
  llmDescription: "방 지식을 가리키는 전사 공개 유형",
  examples: [{ text: "시험" }],
  visibilityPolicy: "inherit",
  fields: [
    { key: "name", label: "이름", dataType: "text", frame: "title", column: "name" },
    { key: "note_ref", label: "방 지식", dataType: "ref", refTypeKey: "t_room_note", column: "noteId" },
  ],
  actions: [],
})
const TYPES: readonly TypeDef[] = [...OBJECT_TYPES, ipSecret, hrSecret, adminSecret, roomNote, linker]

// ─── 심어 둔 데이터 ───
const d = (s: string) => new Date(`${s}T00:00:00Z`)
const ROWS: Record<string, Row[]> = {
  record: [
    { id: "r-pub", title: "공개연혁 ZQ-REC-PUB", kind: "AWARD", startsOn: d("2025-05-01"), visibility: "PUBLIC", note: null },
    { id: "r-int", title: "대외비연혁 ZQ-REC-INT", kind: "GRANT", startsOn: d("2025-03-01"), visibility: "INTERNAL", note: "비밀 메모 ZQ-REC-NOTE", fundingKrw: BigInt(120000000) },
  ],
  grant_decision: [{ id: "g-1", title: "국가과제 ZQ-GRANT", stage: "PREPARING", deadline: d("2026-12-20"), projectId: "p-1" }],
  org: [
    { id: "o-1", name: "기관 ZQ-ORG", type: "UNIVERSITY", billingOrgId: null },
    { id: "o-2", name: "기관둘 ZQ-ORG2", type: "COMPANY", billingOrgId: "o-1" },
  ],
  quote: [{ id: "q-1", code: "HADD-ZQ-QUOTE", quotedAt: d("2026-11-20"), orgId: "o-1", contactId: "ct-1", status: "SENT", discountAmount: 0, vatRate: 10, taxInvoicedAt: null, note: null }],
  shipment: [{ id: "sh-1", code: "SH-ZQ-SHIP", shippedAt: d("2026-11-22"), kind: "SALE", orgId: "o-1", productId: "pr-1", quantity: 2, status: "SHIPPING", quoteId: null, sampleRequestId: null, concentrationPct: null, volumeMl: null, note: null }],
  sample: [{ id: "sp-1", code: "HADD-ZQ-SAMPLE", requestedAt: d("2026-11-21"), orgId: "o-1", contactId: null, productId: null, request: "샘플 요청", referral: "학회", status: "PENDING", sentAt: null, concentrationPct: null, volumeMl: null, note: null }],
  contact: [{ id: "ct-1", code: "CT-ZQ", name: "담당자 ZQ-CONTACT", orgId: "o-1", title: "교수", note: null }],
  meeting: [
    { id: "mt-1", title: "회의록 ZQ-MEET", kind: "external_meeting", startsAt: d("2026-12-08"), endsAt: null, place: "회의실", orgText: "기관 ZQ", takeaways: null, authorId: "a", messageId: "msg-1", roomId: "default-room", taskId: null, attendees: [{ userId: "a" }], agenda: [{ ownerUserId: null, title: "안건", notes: [] }], visibility: "internal" },
    { id: "mt-2", title: "방회의록 ZQ-MEET-ROOM", kind: "internal", startsAt: d("2026-12-08"), endsAt: null, place: null, orgText: null, takeaways: null, authorId: "x", messageId: "msg-2", roomId: "X", taskId: null, attendees: [], agenda: [{ ownerUserId: null, title: "안건", notes: [] }], visibility: "room:X" },
  ],
  stock_move: [{ id: "sm-1", note: "재고입고 ZQ-STOCK", movedAt: d("2026-11-23"), productId: "pr-1", direction: "IN", quantity: 5, concentrationPct: null, shipmentId: "sh-1" }],
  tax_invoice: [
    {
      id: "ti-1", approvalNo: "승인 ZQ-TAX", direction: "SALE", kind: "일반", originalApprovalNo: null, issuedOn: d("2026-11-24"), supplierName: "공급 ZQ-TAX-SUP",
      supplierBizNo: "000-00-00000", buyerName: "기관 ZQ-ORG", buyerBizNo: "111-11-11111", supplyKrw: BigInt(1000000), taxKrw: BigInt(100000), totalKrw: BigInt(1100000),
      orgId: "o-1", quoteId: "q-1", fileName: null, readBy: "text",
    },
  ],
  payment: [{ id: "pm-1", note: "입금자 ZQ-PAY", paidOn: d("2026-11-25"), invoiceId: "ti-1", amountKrw: BigInt(1100000) }],
  ip_progress: [{ id: "ipp-1", stage: "의견제출통지 ZQ-IPPROG", occurred_on: d("2026-11-26"), entity_kind: "trademark", entity_id: "TM-99", status: null, direction: "수신", counterpart: "사무소", next_turn: "us", due_on: null, app_no: null, reg_no: null, probability: null, note: "IP메모 ZQ-IPNOTE", source: "mail" }],
  card: [{ id: "c-1", title: "지식카드 ZQ-CARD", categoryId: "cat-1", version: 2, aiUpdatedAt: d("2026-11-30"), updatedById: null }],
  t_ip_secret: [{ id: "s-ip", name: "IP비밀 ZQ-IP" }],
  t_hr_secret: [{ id: "s-hr", name: "지원자 ZQ-HR" }],
  t_admin_secret: [{ id: "s-ad", name: "관리설정 ZQ-ADMIN" }],
  t_room_note: [{ id: "s-room", name: "방X지식 ZQ-ROOM" }],
  t_linker: [{ id: "l-1", name: "연결대상 ZQ-LINK", noteId: "s-room" }],
}
const REVS: Record<string, RevisionRow[]> = {
  "record:r-pub": [{ fieldKey: "title", op: "update", value: "공개연혁 ZQ-REC-PUB", prevValue: "지난제목 ZQ-HIST", authorKind: "screen", createdAt: d("2026-11-28") }],
}
const EVID: Record<string, EvidenceRow[]> = {
  "record:r-pub": [
    { fieldKey: "title", sourceKind: "chat_message", sourceId: "m-x", quote: "방X원문 ZQ-EV-ROOM", visibility: ["room:X"], capturedAt: d("2026-11-28"), goneAt: null },
    { fieldKey: null, sourceKind: "chat_message", sourceId: "m-c", quote: "전사원문 ZQ-EV-PUB", visibility: [], capturedAt: d("2026-11-28"), goneAt: null },
  ],
}
const LINKS: Record<string, { id: string; label: string }[]> = { "g-1": [{ id: "u-1", label: "담당자 ZQ-OWNER" }] }

/** 메모리 저장소 — read.ts 의 ObjectQuery 를 Prisma 와 같은 뜻으로 푼다. ignoreAllow 는 미리 거르기가 틀린 저장소 */
function memoryStore(opts: { ignoreAllow?: boolean } = {}): ObjectStore {
  const cmp = (a: unknown, b: unknown) => (a instanceof Date ? a.getTime() : (a as number)) - (b instanceof Date ? b.getTime() : (b as number))
  const ok = (row: Row, f: ObjectQuery["filters"][number]) => {
    const v = row[f.column]
    const empty = v === null || v === undefined || (f.stringy && v === "")
    switch (f.op) {
      case "eq": return !empty && (v instanceof Date ? cmp(v, f.value) === 0 : v === f.value)
      case "ne": return !empty && (v instanceof Date ? cmp(v, f.value) !== 0 : v !== f.value)
      case "in": return !empty && (f.value as unknown[]).some((x) => (v instanceof Date ? cmp(v, x) === 0 : v === x))
      case "contains": return !empty && String(v).toLowerCase().includes(String(f.value).toLowerCase())
      case "gte": return !empty && cmp(v, f.value) >= 0
      case "lte": return !empty && cmp(v, f.value) <= 0
      case "is_empty": return f.value ? empty : !empty
    }
  }
  return {
    async list(def, q) {
      let rows = (ROWS[def.key] ?? []).filter((r) => q.filters.every((f) => ok(r, f)) && (!q.anyOf?.length || q.anyOf.some((f) => ok(r, f))))
      if (q.allow && !opts.ignoreAllow) rows = rows.filter((r) => q.allow!.values.includes(String(r[q.allow!.column])))
      rows = [...rows].sort((a, b) => {
        for (const o of q.orderBy) {
          const x = a[o.column], y = b[o.column]
          if (x === y) continue
          if (x === null || x === undefined) return 1
          if (y === null || y === undefined) return -1
          const c = typeof x === "string" ? x.localeCompare(String(y)) : cmp(x, y)
          if (c) return o.dir === "asc" ? c : -c
        }
        return 0
      })
      return rows.slice(q.skip, q.skip + q.take)
    },
    get: async (def, id) => (ROWS[def.key] ?? []).find((r) => r.id === id) ?? null,
    revisions: async (def, id) => REVS[`${def.key}:${id}`] ?? [],
    evidence: async (def, id) => EVID[`${def.key}:${id}`] ?? [],
    linked: async (_def, _via, id) => LINKS[id] ?? [],
  }
}

/** 이 사람이 모든 경로로 받을 수 있는 글 전부 — describe(목록 · 유형마다) · list(유형마다) · get(행마다, include 전부) */
async function everything(viewer: Viewer, store = memoryStore()): Promise<string> {
  const ctx = { viewer, store, types: TYPES }
  const txt = (r: { text: string } | { error: string }) => ("text" in r ? r.text : r.error)
  const out = [txt(await describeType({}, ctx))]
  for (const t of TYPES) {
    out.push(txt(await describeType({ type: t.key }, ctx)))
    out.push(txt(await listObjects({ type: t.key, fields: t.fields.map((f) => f.key), limit: 50 }, ctx)))
    for (const r of ROWS[t.key] ?? []) out.push(txt(await getObject({ type: t.key, id: r.id, include: ["links", "history", "evidence"] }, ctx)))
  }
  return out.join("\n")
}

/** 회사 정보 탭(화면 읽기)이 이 사람에게 줄 수 있는 것 전부 — 유형 목록 · 칸 · 목록(유형마다) · 상세(행마다, 연결 · 이력 · 근거) */
async function everythingOnScreen(viewer: Viewer, store = memoryStore()): Promise<string> {
  const ctx = { viewer, store, types: TYPES }
  const out: unknown[] = [browseTypes(ctx)]
  for (const t of TYPES) {
    out.push(browseFields(ctx, t.key))
    out.push(await browseList({ type: t.key, limit: 50 }, ctx))
    for (const r of ROWS[t.key] ?? []) out.push(await browseDetail({ type: t.key, id: r.id }, ctx))
  }
  return JSON.stringify(out, (_k, v) => (typeof v === "bigint" ? v.toString() : v))
}

const ALL = ["ZQ-REC-PUB", "ZQ-REC-INT", "ZQ-REC-NOTE", "ZQ-GRANT", "ZQ-ORG", "ZQ-ORG2", "ZQ-IP", "ZQ-HR", "ZQ-ADMIN", "ZQ-ROOM", "ZQ-LINK", "ZQ-HIST", "ZQ-EV-ROOM", "ZQ-EV-PUB", "ZQ-OWNER", "ZQ-CARD", "ZQ-QUOTE", "ZQ-SHIP", "ZQ-SAMPLE", "ZQ-CONTACT", "ZQ-MEET", "ZQ-MEET-ROOM", "ZQ-STOCK", "ZQ-TAX", "ZQ-TAX-SUP", "ZQ-PAY", "ZQ-IPPROG", "ZQ-IPNOTE"]
const has = (text: string, mark: string) => new RegExp(`${mark}(?![-A-Z0-9])`).test(text)

const member = viewerFrom({ userId: "m", active: true, admin: false, ip: false, hr: false, roomIds: [] })
const everyone = viewerFrom({ userId: "a", active: true, admin: true, ip: true, hr: true, roomIds: ["X"] })

/**
 * 음성 권한 시험 표(계획 §2-4) — 보는 사람마다 볼 수 있는 것. 나머지는 하나도 보이면 안 된다.
 * 등록 유형(OBJECT_TYPES)마다 아래 TYPE_CASES 에 한 줄이 있어야 한다.
 */
const CASES: { who: string; viewer: Viewer; sees: string[] }[] = [
  { who: "모든 권한(관리자 · IP · 채용 · 방 X)", viewer: everyone, sees: ALL },
  {
    who: "일반 구성원(방 X 비참여 · IP 비구성원 · 채용 담당 아님 · MEMBER)",
    viewer: member,
    sees: ["ZQ-REC-PUB", "ZQ-REC-INT", "ZQ-REC-NOTE", "ZQ-GRANT", "ZQ-ORG", "ZQ-ORG2", "ZQ-LINK", "ZQ-HIST", "ZQ-EV-PUB", "ZQ-OWNER", "ZQ-CARD", "ZQ-QUOTE", "ZQ-SHIP", "ZQ-SAMPLE", "ZQ-CONTACT", "ZQ-MEET", "ZQ-STOCK", "ZQ-TAX", "ZQ-TAX-SUP", "ZQ-PAY"],
  },
  { who: "방 X 참여자만", viewer: viewerFrom({ userId: "x", active: true, admin: false, ip: false, hr: false, roomIds: ["X"] }), sees: ["ZQ-REC-PUB", "ZQ-REC-INT", "ZQ-REC-NOTE", "ZQ-GRANT", "ZQ-ORG", "ZQ-ORG2", "ZQ-LINK", "ZQ-HIST", "ZQ-EV-PUB", "ZQ-OWNER", "ZQ-ROOM", "ZQ-EV-ROOM", "ZQ-CARD", "ZQ-QUOTE", "ZQ-SHIP", "ZQ-SAMPLE", "ZQ-CONTACT", "ZQ-MEET", "ZQ-MEET-ROOM", "ZQ-STOCK", "ZQ-TAX", "ZQ-TAX-SUP", "ZQ-PAY"] },
  {
    who: "지식재산권 구성원(관리자 · 채용 · 방 X 아님)",
    viewer: viewerFrom({ userId: "i", active: true, admin: false, ip: true, hr: false, roomIds: [] }),
    sees: ["ZQ-REC-PUB", "ZQ-REC-INT", "ZQ-REC-NOTE", "ZQ-GRANT", "ZQ-ORG", "ZQ-ORG2", "ZQ-IP", "ZQ-LINK", "ZQ-HIST", "ZQ-EV-PUB", "ZQ-OWNER", "ZQ-CARD", "ZQ-QUOTE", "ZQ-SHIP", "ZQ-SAMPLE", "ZQ-CONTACT", "ZQ-MEET", "ZQ-STOCK", "ZQ-TAX", "ZQ-TAX-SUP", "ZQ-PAY", "ZQ-IPPROG", "ZQ-IPNOTE"],
  },
  { who: "퇴사자(관리자 · IP 였어도)", viewer: viewerFrom({ userId: "r", active: false, admin: true, ip: true, hr: true, roomIds: ["X"] }), sees: [] },
  { who: "외부 자료 생성 경로", viewer: EXTERNAL_VIEWER, sees: ["ZQ-REC-PUB", "ZQ-GRANT", "ZQ-ORG", "ZQ-ORG2", "ZQ-LINK", "ZQ-OWNER", "ZQ-QUOTE", "ZQ-SHIP", "ZQ-SAMPLE"] },
]

/** 등록 유형마다 이 시험이 심어 둔 것 — 유형을 등록하면 여기 한 줄(심을 행 · 범위)을 더해야 지나간다 */
const TYPE_CASES: Record<string, string> = {
  record: "column — 공개(PUBLIC) · 대외비(INTERNAL) 행, 값 이력, 방 X · 전사 근거",
  grant_decision: "inherit — 전사 행, 담당 연결",
  org: "inherit — 전사 행 둘, 청구처 이웃",
  card: "fixed [internal] — 재직 구성원만, 외부 자료 경로는 못 본다",
  quote: "inherit — 전사 행(기관 o-1 을 가리킨다)",
  shipment: "inherit — 전사 행(기관 o-1 을 가리킨다)",
  sample: "inherit — 전사 행(기관 o-1 을 가리킨다)",
  contact: "fixed [internal] — 재직 구성원만. 외부 자료 경로는 견적(q-1)의 담당 연락처 이웃으로도 이름을 못 본다",
  meeting: "column 토큰 글자 — 전사방 회의록 internal 은 재직 구성원, 방 X 회의록 room:X(+internal) 은 방 X 참여자만. 외부 자료 경로는 둘 다 못 본다",
  stock_move: "장부 · fixed [internal] — 재직 구성원만. 출고(sh-1)를 가리키지만 외부 자료 경로는 재고 줄을 못 본다",
  tax_invoice: "장부 · fixed [internal] — 재직 구성원만. 공급자 · 금액도 외부 자료 경로에 안 나간다",
  payment: "장부 · fixed [internal] — 재직 구성원만(세금계산서 ti-1 을 가리킨다)",
  ip_progress: "장부 · fixed [group:ip] — 지식재산권 구성원만. 비구성원은 describe_type 에서도 유형을 못 본다",
}

test("지식재산권 비구성원 — describe_type 목록에 ip_progress 가 없고, 구성원에게는 있다", async () => {
  const txt = async (v: Viewer) => {
    const r = await describeType({}, { viewer: v, store: memoryStore(), types: TYPES })
    return "text" in r ? r.text : r.error
  }
  assert.ok(!(await txt(member)).includes("ip_progress"))
  assert.ok((await txt(viewerFrom({ userId: "i", active: true, admin: false, ip: true, hr: false, roomIds: [] }))).includes("ip_progress"))
})

test("등록 유형마다 음성 권한 시험 줄이 있다", () => {
  assert.deepEqual(Object.keys(TYPE_CASES).sort(), OBJECT_TYPES.map((t) => t.key).sort())
  for (const t of OBJECT_TYPES) assert.ok(ROWS[t.key]?.length, `${t.key} 에 심은 행이 없다`)
})

for (const c of CASES)
  test(`음성 권한 — ${c.who}`, async () => {
    const text = await everything(c.viewer)
    for (const m of ALL) {
      if (c.sees.includes(m)) assert.ok(has(text, m), `${c.who}: 보여야 하는 ${m} 가 없다`)
      else assert.ok(!has(text, m), `${c.who}: ${m} 가 샜다`)
    }
  })

for (const c of CASES)
  test(`음성 권한(회사 정보 탭) — ${c.who}`, async () => {
    const text = await everythingOnScreen(c.viewer)
    for (const m of ALL) {
      if (c.sees.includes(m)) assert.ok(has(text, m), `${c.who}: 보여야 하는 ${m} 가 화면에 없다`)
      else assert.ok(!has(text, m), `${c.who}: ${m} 가 화면으로 샜다`)
    }
  })

test("회사 정보 탭 — 미리 거르기가 틀린 저장소여도 새지 않고, 못 보는 것과 없는 것은 같은 답", async () => {
  const text = await everythingOnScreen(EXTERNAL_VIEWER, memoryStore({ ignoreAllow: true }))
  for (const m of ["ZQ-REC-INT", "ZQ-REC-NOTE", "ZQ-HIST", "ZQ-EV-PUB"]) assert.ok(!has(text, m), m)
  const ext = { viewer: EXTERNAL_VIEWER, store: memoryStore(), types: TYPES }
  assert.deepEqual(await browseDetail({ type: "record", id: "r-int" }, ext), await browseDetail({ type: "record", id: "no-such-id" }, ext))
  const m = { viewer: member, store: memoryStore(), types: TYPES }
  const hidden = await browseList({ type: "t_ip_secret" }, m)
  const none = await browseList({ type: "no_such_type" }, m)
  assert.ok(!hidden.ok && !none.ok)
  assert.equal(hidden.error.replace("t_ip_secret", "?"), none.error.replace("no_such_type", "?"))
  assert.ok(!browseTypes(m).some((t) => t.key.startsWith("t_ip") || t.key.startsWith("t_hr") || t.key.startsWith("t_admin") || t.key === "t_room_note"))
})

test("회사 정보 탭 — 칸은 정의 그대로 빠짐없이, 선택지는 이름표, 거르기 · 정렬 · 쪽은 list_objects 와 같다", async () => {
  const c = { viewer: everyone, store: memoryStore(), types: TYPES }
  for (const t of OBJECT_TYPES) {
    const meta = browseFields(c, t.key)!
    assert.deepEqual(meta.fields.map((f) => f.key), t.fields.map((f) => f.key), t.key)
    const r = await browseList({ type: t.key, limit: 50 }, c)
    assert.ok(r.ok, t.key)
    for (const row of r.rows) assert.deepEqual(Object.keys(row.cells).sort(), t.fields.map((f) => f.key).sort(), t.key)
  }
  const award = await browseList({ type: "record", filters: [{ field: "kind", op: "eq", value: "award" }] }, c)
  const text = await listObjects({ type: "record", filters: [{ field: "kind", op: "eq", value: "award" }], limit: 50 }, c)
  assert.ok(award.ok && "text" in text)
  for (const row of award.rows) assert.ok(text.text.includes(`[${row.id}]`), row.id)
  assert.equal(award.rows.length, text.text.split("\n").filter((l) => l.startsWith("- [")).length)
  const kind = award.rows[0]?.cells.kind?.text
  if (kind) assert.ok(!/\(/.test(kind), `선택지는 이름표만: ${kind}`)
  const bad = await browseList({ type: "record", filters: [{ field: "no_field", op: "eq", value: "x" }] }, c)
  assert.ok(!bad.ok && /거를 수 없는 칸/.test(bad.error))
  const one = await browseList({ type: "record", limit: 1 }, c)
  assert.ok(one.ok && one.next === 1)
  const two = await browseList({ type: "record", limit: 1, cursor: "1" }, c)
  assert.ok(two.ok && two.skip === 1 && two.rows[0]?.id !== one.rows[0]?.id)
})

test("미리 거르기가 틀린 저장소여도 행마다 다시 봐서 새지 않는다", async () => {
  const text = await everything(EXTERNAL_VIEWER, memoryStore({ ignoreAllow: true }))
  for (const m of ["ZQ-REC-INT", "ZQ-REC-NOTE", "ZQ-HIST", "ZQ-EV-PUB"]) assert.ok(!has(text, m), m)
})

test("못 보는 유형 · 행은 없는 것과 같은 말로 답한다", async () => {
  const ctx = { viewer: member, store: memoryStore(), types: TYPES }
  const hidden = await describeType({ type: "t_ip_secret" }, ctx)
  const none = await describeType({ type: "no_such_type" }, ctx)
  assert.equal("error" in hidden && hidden.error.replace("t_ip_secret", "?"), "error" in none && none.error.replace("no_such_type", "?"))
  const ext = { ...ctx, viewer: EXTERNAL_VIEWER }
  assert.deepEqual(await getObject({ type: "record", id: "r-int" }, ext), await getObject({ type: "record", id: "no-such-id" }, ext))
  // 목록 개수도 가린 것을 셈하지 않는다
  const list = await listObjects({ type: "record" }, ext)
  assert.ok("text" in list && /1–1번째/.test(list.text), JSON.stringify(list))
})

test("질문 경로에 가면 안 되는 유형은 describe_type 목록에도 없다", async () => {
  const r = await describeType({}, { viewer: member, store: memoryStore(), types: TYPES })
  assert.ok("text" in r)
  for (const k of ["t_ip_secret", "t_hr_secret", "t_admin_secret", "t_room_note"]) assert.ok(!r.text.includes(k), k)
  for (const k of ["record", "grant_decision", "org"]) assert.ok(r.text.includes(`- ${k} ·`), k)
})

// ─── 읽기 동작 ───

const ctx = () => ({ viewer: member, store: memoryStore(), types: TYPES })

test("describe_type — 칸 · 선택지 키 · 거르기 · 정렬 · 동작", async () => {
  const r = await describeType({ type: "record" }, ctx())
  assert.ok("text" in r)
  assert.match(r.text, /kind · 종류 · 고르기 · 선택지 grant\(지원사업\) · award\(수상\)/)
  assert.match(r.text, /거를 수 있는 칸: title, kind, organizer, starts_on, ends_on, status, visibility/)
  assert.match(r.text, /save · 남기기 · 고치기 → save_company_record/)
  assert.match(r.text, /delete · 지우기 → delete_company_record \(되돌리기 어려움\)/)
})

test("list_objects — 선택지 키로 거르고, 값은 선택지 키(이름표)로 보인다", async () => {
  const r = await listObjects({ type: "record", filters: [{ field: "kind", op: "eq", value: "award" }], fields: ["kind"] }, ctx())
  assert.ok("text" in r)
  assert.match(r.text, /\[r-pub\] 공개연혁 ZQ-REC-PUB · starts_on: 2025-05-01 · visibility: public\(외부 공개 가능\) · kind: award\(수상\)/)
  assert.ok(!r.text.includes("r-int"))
})

test("list_objects — 날짜 범위 · 기본 정렬(시작일 내림차순) · 쪽 넘기기", async () => {
  const c = ctx()
  const a = await listObjects({ type: "record", filters: [{ field: "starts_on", op: "gte", value: "2025-01-01" }], limit: 1 }, c)
  assert.ok("text" in a)
  assert.match(a.text, /\[r-pub\]/)
  assert.match(a.text, /다음 쪽: cursor "1"/)
  const b = await listObjects({ type: "record", filters: [{ field: "starts_on", op: "gte", value: "2025-01-01" }], limit: 1, cursor: "1" }, c)
  assert.ok("text" in b && /\[r-int\]/.test(b.text) && !/다음 쪽/.test(b.text))
  const asc = await listObjects({ type: "record", sort: "starts_on" }, c)
  assert.ok("text" in asc && asc.text.indexOf("r-int") < asc.text.indexOf("r-pub"))
})

test("list_objects — 거를 수 없는 칸 · 모르는 선택지 · 맞지 않는 연산 · 정렬 못 하는 칸은 오류", async () => {
  const c = ctx()
  const err = async (args: Record<string, unknown>) => {
    const r = await listObjects({ type: "record", ...args }, c)
    assert.ok("error" in r, JSON.stringify(args))
    return r.error
  }
  assert.match(await err({ filters: [{ field: "note", op: "contains", value: "x" }] }), /거를 수 없는 칸: 「note」/)
  assert.match(await err({ filters: [{ field: "kind", op: "eq", value: "AWARDX" }] }), /kind 의 선택지가 아닙니다/)
  assert.match(await err({ filters: [{ field: "starts_on", op: "contains", value: "2025" }] }), /contains 를 쓸 수 없습니다/)
  assert.match(await err({ filters: [{ field: "starts_on", op: "gte", value: "어제" }] }), /YYYY-MM-DD/)
  assert.match(await err({ sort: "note" }), /정렬할 수 없는 칸/)
  assert.match(await err({ fields: ["nope"] }), /없는 칸/)
})

test("list_objects — CRM 견적 · 샘플 · 출고(옛 list_quotes · list_samples · list_shipments 자리) — 기관은 이름으로, 등록 전 유형은 키:id", async () => {
  const c = ctx()
  const q = await listObjects({ type: "quote", fields: ["status"] }, c)
  assert.ok("text" in q)
  assert.match(q.text, /\[q-1\] HADD-ZQ-QUOTE · quoted_at: 2026-11-20 · org: \[org:o-1\] 기관 ZQ-ORG · status: sent\(발송\)/)
  const sh = await listObjects({ type: "shipment", fields: ["product", "quantity", "kind"] }, c)
  assert.ok("text" in sh && /org: \[org:o-1\] 기관 ZQ-ORG · product: product:pr-1 · quantity: 2 · kind: sale\(판매\)/.test(sh.text), JSON.stringify(sh))
  // 기관으로 거르기(옛 도구의 「기관 코드」 검색 자리) — find_org 로 찾은 id
  const byOrg = await listObjects({ type: "sample", filters: [{ field: "org", op: "eq", value: "o-1" }] }, c)
  assert.ok("text" in byOrg && /\[sp-1\]/.test(byOrg.text))
  const none = await listObjects({ type: "sample", filters: [{ field: "org", op: "eq", value: "o-2" }] }, c)
  assert.ok("text" in none && /조건에 맞는 것이 없습니다/.test(none.text))
})

test("음성 권한 — list_objects 의 ref 칸도 이웃처럼 권한을 지난다: 못 보는 대상은 제목은 물론 id 도 보이지 않는다", async () => {
  const args = { type: "t_linker", fields: ["note_ref"] }
  const outsider = await listObjects(args, ctx())
  assert.ok("text" in outsider && /\[l-1\] 연결대상 ZQ-LINK/.test(outsider.text))
  assert.ok(!outsider.text.includes("s-room") && !has(outsider.text, "ZQ-ROOM"), outsider.text)
  const inRoom = await listObjects(args, { ...ctx(), viewer: viewerFrom({ userId: "x", active: true, admin: false, ip: false, hr: false, roomIds: ["X"] }) })
  assert.ok("text" in inRoom && /note_ref: \[t_room_note:s-room\] 방X지식 ZQ-ROOM/.test(inRoom.text), JSON.stringify(inRoom))
})

test("get_object — 모든 칸 · 이웃(등록 유형은 제목, 등록 예정은 키:id) · 담당 · 이력 · 근거", async () => {
  const c = ctx()
  const o = await getObject({ type: "org", id: "o-2" }, c)
  assert.ok("text" in o)
  assert.match(o.text, /billing_org · 청구처: \[org:o-1\] 기관 ZQ-ORG/)
  assert.match(o.text, /type · 종류: company\(기업\)/)
  const g = await getObject({ type: "grant_decision", id: "g-1", include: ["links"] }, c)
  assert.ok("text" in g)
  assert.match(g.text, /project · 과제 프로젝트: project:p-1/)
  assert.match(g.text, /owners · 담당: 담당자 ZQ-OWNER/)
  assert.match(g.text, /stage · 상태: preparing\(준비\)/)
  const r = await getObject({ type: "record", id: "r-pub", include: ["history", "evidence"] }, c)
  assert.ok("text" in r)
  assert.match(r.text, /2026-11-28 09:00 · screen · title: 지난제목 ZQ-HIST → 공개연혁 ZQ-REC-PUB/)
  assert.match(r.text, /근거\(1건\):/)
  const i = await getObject({ type: "record", id: "r-int" }, c)
  assert.ok("text" in i && /funding · 지원금: 120,000,000원/.test(i.text))
  assert.match(JSON.stringify(await getObject({ type: "record", id: "r-pub", include: ["bogus"] }, c)), /include 에 쓸 수 없는 값/)
})

test("거르기 → Prisma where — 선택지는 기존 값, 날짜는 Date, is_empty 는 빈 문자열까지", () => {
  const fs = toColumnFilters(
    grantDecisionType,
    [
      { field: "stage", op: "in", value: "preparing, submitted" },
      { field: "deadline", op: "lte", value: "2026-12-31" },
      { field: "title", op: "is_empty", value: "false" },
    ],
    OPTION_SET_MAP
  )
  const q = prismaArgs({ filters: fs, allow: null, orderBy: [{ column: "deadline", dir: "asc" }, { column: "id", dir: "asc" }], skip: 0, take: 21 }, (c) => nullableColumn(grantDecisionType, c))
  assert.deepEqual(q.where, {
    AND: [
      { stage: { in: ["PREPARING", "SUBMITTED"] } },
      { deadline: { lte: new Date("2026-12-31T00:00:00Z") } },
      { NOT: { title: "" } }, // title 은 비울 수 없는 칼럼 — 빈 문자열만 본다
    ],
  })
  assert.deepEqual(q.orderBy, [{ deadline: { sort: "asc", nulls: "last" } }, { id: "asc" }])
  // 비울 수 없는 칼럼에는 nulls 를 주지 않는다(Prisma 가 거절한다 — 로컬 DB 확인에서 잡힌 것)
  assert.equal(nullableColumn(orgType, "name"), false)
  assert.equal(nullableColumn(recordType, "startsOn"), true)
  assert.equal(nullableColumn(recordType, "title"), false)
  // 비울 수 없는 칼럼의 is_empty — 글은 빈 문자열만, 글이 아니면 아무것도 고르지 않는다(null 비교를 Prisma 가 거절한다)
  const empty = (field: string, value: string, def = recordType) =>
    prismaArgs({ filters: toColumnFilters(def, [{ field, op: "is_empty", value }], OPTION_SET_MAP), allow: null, orderBy: [], skip: 0, take: 1 }, (c) => nullableColumn(def, c)).where
  assert.deepEqual(empty("title", "true"), { AND: [{ title: "" }] })
  assert.deepEqual(empty("title", "false"), { AND: [{ NOT: { title: "" } }] })
  assert.deepEqual(empty("kind", "true"), { AND: [{ id: { in: [] } }] })
  assert.deepEqual(empty("kind", "false"), { AND: [{}] })
  assert.deepEqual(empty("organizer", "true"), { AND: [{ OR: [{ organizer: null }, { organizer: "" }] }] })
  const allow = prismaArgs({ filters: [], allow: { column: "visibility", values: ["PUBLIC"] }, orderBy: [], skip: 0, take: 1 })
  assert.deepEqual(allow.where, { AND: [{ visibility: { in: ["PUBLIC"] } }] })
  assert.deepEqual(toColumnFilters(orgType, [{ field: "type", op: "eq", value: "병원" }], OPTION_SET_MAP)[0].value, "HOSPITAL")
  assert.equal(toColumnFilters(recordType, undefined, OPTION_SET_MAP).length, 0)
})

// ─── 화면 읽기(queryRows · getRow) — 회의록 화면 · PDF 가 쓴다. list_objects · get_object 와 같은 권한 ───

test("queryRows — 방 회의록은 그 방 참여자에게만, 미리 거르기가 틀린 저장소에서도 행마다 다시 본다", async () => {
  for (const store of [memoryStore(), memoryStore({ ignoreAllow: true })]) {
    const out = await queryRows({ type: "meeting" }, { viewer: member, store, types: TYPES })
    assert.ok(!("error" in out))
    if ("error" in out) return
    assert.deepEqual(out.rows.map((r) => r.id), ["mt-1"])
    const inRoom = await queryRows({ type: "meeting" }, { viewer: viewerFrom({ userId: "x", active: true, admin: false, ip: false, hr: false, roomIds: ["X"] }), store, types: TYPES })
    assert.ok(!("error" in inRoom) && inRoom.rows.map((r) => r.id).sort().join() === "mt-1,mt-2")
  }
  const gone = await queryRows({ type: "meeting" }, { ...ctx(), viewer: viewerFrom({ userId: "r", active: false, admin: true, ip: true, hr: true, roomIds: ["X"] }) })
  assert.ok("error" in gone, "퇴사자는 유형째 없는 것과 같다")
})

test("queryRows — anyOf 는 하나라도 맞으면(OR), filters 는 모두(AND). in 상한은 부르는 쪽이 늘린다", async () => {
  const everyoneCtx = { ...ctx(), viewer: everyone }
  const or = await queryRows({ type: "meeting", anyOf: [{ field: "title", op: "contains", value: "방회의록" }, { field: "org_text", op: "contains", value: "기관 ZQ" }] }, everyoneCtx)
  assert.ok(!("error" in or) && or.rows.length === 2)
  const and = await queryRows({ type: "meeting", filters: [{ field: "kind", op: "eq", value: "internal" }], anyOf: [{ field: "message_id", op: "in", value: "msg-1,msg-2" }] }, everyoneCtx)
  assert.ok(!("error" in and) && and.rows.map((r) => r.id).join() === "mt-2")
  const many = Array.from({ length: 40 }, (_, i) => `m${i}`).join(",")
  assert.ok("error" in (await queryRows({ type: "meeting", anyOf: [{ field: "message_id", op: "in", value: many }] }, everyoneCtx)))
  assert.ok(!("error" in (await queryRows({ type: "meeting", anyOf: [{ field: "message_id", op: "in", value: many }], inMax: 300 }, everyoneCtx))))
})

test("getRow — 못 보는 회의록은 없는 것과 같은 null", async () => {
  assert.equal(await getRow("meeting", "mt-2", ctx()), null)
  assert.equal(await getRow("meeting", "없음", ctx()), null)
  assert.equal((await getRow("meeting", "mt-1", ctx()))?.row.id, "mt-1")
  assert.equal((await getRow("meeting", "mt-2", { ...ctx(), viewer: everyone }))?.row.id, "mt-2")
})

test("prismaArgs — anyOf 는 AND 안의 OR 하나로", () => {
  const a = prismaArgs({ filters: [], allow: null, anyOf: [{ column: "title", op: "contains", value: "x", stringy: true }, { column: "orgText", op: "contains", value: "x", stringy: true }], orderBy: [], skip: 0, take: 1 })
  assert.deepEqual(a.where, { AND: [{ OR: [{ title: { contains: "x", mode: "insensitive" } }, { orgText: { contains: "x", mode: "insensitive" } }] }] })
})

// ─── 이름 풀기 — 다른 대상을 가리키는 칸은 id 대신 이름(2026-12-10, 회사 정보 탭 후속) ───
const NAMES: Record<string, Record<string, string>> = {
  member: { a: "작성자 ZQ-NAME-A", x: "방사람 ZQ-NAME-X", u9: "고친사람 ZQ-NAME-U9" },
  room: { "default-room": "전체 ZQ-ROOM-DEFAULT", X: "방X이름 ZQ-ROOM-X" },
  card_category: { "cat-1": "제품 ZQ-CAT" },
  product: { "pr-1": "애드젤 ZQ-PRODUCT" },
  project: { "p-1": "과제 ZQ-PROJECT" },
  trademark: { "TM-99": "상표 ZQ-TM" },
}
function namedStore(asked: string[] = []): ObjectStore {
  const base = memoryStore()
  return {
    ...base,
    async names(kind, ids) {
      for (const id of ids) asked.push(`${kind}:${id}`)
      return new Map(ids.flatMap((id) => (NAMES[kind]?.[id] ? [[id, NAMES[kind][id]] as [string, string]] : [])))
    },
  }
}
const withUpdater = (rows: Row[]) => rows.map((r) => ({ ...r, updatedById: "u9" }))

test("이름 — 회사 정보 표: 지식 카드 분류 · 고친 사람이 id 가 아니라 이름이다", async () => {
  const saved = ROWS.card
  ROWS.card = withUpdater(saved)
  try {
    const r = await browseList({ type: "card" }, { viewer: member, store: namedStore(), types: TYPES })
    assert.ok(r.ok)
    const c = r.rows[0].cells
    assert.equal(c.category?.text, "제품 ZQ-CAT")
    assert.equal(c.updated_by?.text, "고친사람 ZQ-NAME-U9")
    assert.doesNotMatch(JSON.stringify(r.rows), /cat-1|"u9"|card_category:/)
  } finally {
    ROWS.card = saved
  }
})

test("이름 — 상세 · 도구 글도 이름. 도구 글은 거르기에 쓸 id 를 괄호로 남긴다", async () => {
  const d1 = await browseDetail({ type: "meeting", id: "mt-1" }, { viewer: member, store: namedStore(), types: TYPES })
  assert.ok(d1.ok)
  assert.equal(d1.row.cells.author?.text, "작성자 ZQ-NAME-A")
  assert.equal(d1.row.cells.room_id?.text, "전체 ZQ-ROOM-DEFAULT")
  const g = await getObject({ type: "shipment", id: "sh-1" }, { viewer: member, store: namedStore(), types: TYPES })
  assert.ok("text" in g)
  assert.match(g.text, /product · 제품: \[product:pr-1\] 애드젤 ZQ-PRODUCT/)
  const l = await listObjects({ type: "meeting", fields: ["author"] }, { viewer: member, store: namedStore(), types: TYPES })
  assert.ok("text" in l)
  assert.match(l.text, /author: 작성자 ZQ-NAME-A \[member:a\]/)
})

test("이름 — 지식재산권 대상은 종류 칸을 보고 상표 · 특허 이름을 찾는다", async () => {
  const asked: string[] = []
  const r = await browseList({ type: "ip_progress" }, { viewer: everyone, store: namedStore(asked), types: TYPES })
  assert.ok(r.ok)
  assert.equal(r.rows.length, 1)
  assert.equal(r.rows[0].cells.entity_id?.text, "상표 ZQ-TM")
  assert.deepEqual(asked, ["trademark:TM-99"])
})

test("이름 — 못 찾은 대상은 「알 수 없음」, 화면에 날 id 를 보이지 않는다", async () => {
  const saved = ROWS.card
  ROWS.card = saved.map((r) => ({ ...r, categoryId: "gone-cat", updatedById: "gone-user" }))
  try {
    const r = await browseList({ type: "card" }, { viewer: member, store: namedStore(), types: TYPES })
    assert.ok(r.ok)
    assert.equal(r.rows[0].cells.category?.text, "(알 수 없음)")
    assert.equal(r.rows[0].cells.updated_by?.text, "(알 수 없음)")
  } finally {
    ROWS.card = saved
  }
})

test("거부 — 이름은 볼 수 있는 행의 칸 값만 찾는다(못 보는 방 회의록의 사람 · 방은 묻지도 않는다)", async () => {
  const asked: string[] = []
  const r = await browseList({ type: "meeting" }, { viewer: member, store: namedStore(asked), types: TYPES })
  assert.ok(r.ok)
  assert.deepEqual(r.rows.map((x) => x.id), ["mt-1"])
  assert.ok(!asked.includes("room:X") && !asked.includes("member:x"), asked.join(","))
  const d2 = await browseDetail({ type: "meeting", id: "mt-2" }, { viewer: member, store: namedStore(asked), types: TYPES })
  assert.equal(d2.ok, false)
  assert.ok(!asked.includes("room:X"))
})
