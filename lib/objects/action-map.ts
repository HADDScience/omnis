// run_action 의 이름표(argMap, P10) — 유형의 칸 키를 감싼 기존 도구의 인자로 바꾼다. 데이터 · 순수 함수만 둔다.
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §3-3
//
// 정의(lib/objects/types)가 아니라 여기 둔다 — 정의에 넣으면 유형 버전이 모두 올라 objects:sync 를 운영에서 다시 돌려야 한다.
// 적지 않은 키는 거절한다. confirm 은 어디에도 없다 — 확인은 바깥(run_action 의 confirm)에서만 온다.
import type { ActionDef, FieldDef, TypeDef } from "./define"
import { toLegacyOption } from "./index"

/** "arg" 그대로, 또는 { arg, refColumn } — 가리키는 행의 id 를 그 행의 다른 칼럼 값으로 바꾼다(기관은 도구가 코드로 찾는다) */
export type ArgTarget = string | { arg: string; refColumn: string }

export interface ActionArgs {
  /** 대상 id 를 받는 인자. 없으면 id 를 받지 않는다(만들기) */
  id?: ArgTarget
  fields?: Readonly<Record<string, ArgTarget>>
  /** 칸이 아닌 도구 인자 — 이름 그대로 넘긴다 */
  extra?: readonly string[]
  /** 늘 같은 값으로 넘기는 도구 인자 — 도구 하나가 여러 동작을 맡을 때(ip_progress_edit 의 action). 입력으로는 받지 않는다 */
  fixed?: Readonly<Record<string, string>>
}

const ORG: ArgTarget = { arg: "org", refColumn: "code" }
const same = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, k]))

const SAMPLE = { requested_at: "date", org: ORG, product: "product_id", request: "content", concentration_pct: "concentration", ...same("referral", "volume_ml", "note") }
const SHIPMENT = { shipped_at: "date", org: ORG, product: "product_id", concentration_pct: "concentration", ...same("kind", "quantity", "status", "volume_ml", "note") }
const ORG_FIELDS = { type: "org_type", ...same("name", "address", "note") }

export const ACTION_ARGS: Readonly<Record<string, Readonly<Record<string, ActionArgs>>>> = {
  record: {
    save: {
      id: "record_id",
      fields: {
        ...same("title", "kind", "organizer", "starts_on", "ends_on", "period_raw", "status", "subject", "role", "grant_no", "prize", "venue", "partner", "note", "visibility"),
        funding: "funding_krw",
        own_cash: "own_cash_krw",
        own_in_kind: "own_in_kind_krw",
      },
    },
    delete: { id: "record_id" },
  },
  grant_decision: {
    add: { extra: ["notice"] },
    update: {
      id: "decision",
      fields: same("stage", "stage_reason", "note", "deadline", "selected_on", "awarded_amount", "agreement_on", "starts_on", "ends_on", "completed_on", "task", "project", "nas_folder"),
      extra: ["owners"],
    },
    remove: { id: "decision" },
  },
  org: {
    create: { fields: ORG_FIELDS },
    update: { id: ORG, fields: { ...ORG_FIELDS, billing_org: { arg: "billing_org", refColumn: "code" } }, extra: ["note_add", "evidence"] },
  },
  contact: { create: { fields: { org: ORG, job_title: "title", ...same("name", "note") }, extra: ["phone", "email"] } },
  card: {
    // category 는 칸으로는 분류 id 지만 도구는 분류 이름을 받는다 — 이름 그대로 넘긴다
    save: { id: "card", fields: same("title"), extra: ["category", "markdown", "append", "tags"] },
    delete: { id: "card" },
  },
  quote: {
    create: { fields: { org: ORG, quoted_at: "date", ...same("status", "discount", "note") }, extra: ["items"] },
    update: { id: "quote_id", fields: same("status", "note", "tax_invoiced_at") },
    delete: { id: "quote_id" },
  },
  shipment: {
    create: { fields: { ...SHIPMENT, quote: "quote_id" } },
    update: { id: "shipment_id", fields: SHIPMENT },
    delete: { id: "shipment_id" },
  },
  sample: {
    create: { fields: SAMPLE, extra: ["quantity", "contact", "create_org", "org_type"] },
    update: { id: "sample_id", fields: SAMPLE, extra: ["quantity", "sent"] },
    delete: { id: "sample_id", extra: ["keep_shipments"] },
  },
  // ─── 장부(P10) — 감싼 도구가 확인 · 미리보기를 그대로 맡는다 ───
  // 방향(direction)은 칸으로 받지 않는다 — record_stock 은 입고 · 출고 · 실사(count)를 mode 로 받고, 실사는 방향이 결과로 정해진다
  stock_move: {
    record: { fields: { moved_at: "date", product: "product_id", concentration_pct: "concentration", ...same("quantity", "note") }, extra: ["mode"] },
    delete: { id: "move_id" },
  },
  // 올리기는 파일(upload_file)로만 — 칸 값으로 세금계산서를 만들지 않는다. 잇기는 견적 칸만(빈 값이면 끊기)
  tax_invoice: {
    import: { extra: ["file", "accept_vision", "twin_is_different", "keep_original", "skip"] },
    link: { id: "invoice_id", fields: { quote: "quote_id" } },
    delete: { id: "invoice_id" },
  },
  payment: {
    record: { fields: { invoice: "invoice_id", paid_on: "date", ...same("amount", "note") } },
    settle: { extra: ["invoice_ids"] },
    delete: { id: "payment_id" },
  },
  // add_progress 는 read_guide 확인 코드(guide)가 있어야 쓴다 — 그대로 넘긴다. 상태 · 번호는 도구가 사건에서 정한다
  ip_progress: {
    add: {
      fields: {
        occurred_on: "date", entity_kind: "entityKind", entity_id: "entityId", next_turn: "nextTurn", due_on: "dueOn", app_no: "appNo", reg_no: "regNo",
        ...same("event", "status", "direction", "counterpart", "probability", "note"),
      },
      extra: ["raw", "source", "guide"],
    },
    turn: { id: "id", fields: same("next_turn", "due_on"), fixed: { action: "turn" } },
    delete: { id: "id", fixed: { action: "delete" } },
  },
}

export const argsOf = (typeKey: string, action: string): ActionArgs | undefined => ACTION_ARGS[typeKey]?.[action]

/** id 없이는 부를 수 없나 — upsert 는 id 가 없으면 새로 만든다 */
export const needsId = (a: ActionDef, m: ActionArgs) => !!m.id && a.kind !== "upsert"

/** 받는 입력 키 — describe_type 과 거절 글이 함께 쓴다 */
export function inputKeys(a: ActionDef, m: ActionArgs): string[] {
  return [...(m.id ? [needsId(a, m) ? "id(필수)" : "id(고칠 때)"] : []), ...Object.keys(m.fields ?? {}), ...(m.extra ?? [])]
}

/** 입력 — [{ field, value }](Gemini 에 빈 object 를 보낼 수 없어 목록이 기본) 또는 { 칸: 값 }. 같은 칸이 둘이면 오류 */
export function entriesOf(raw: unknown): [string, unknown][] | { error: string } {
  if (raw === undefined || raw === null) return []
  const list: [string, unknown][] = []
  if (Array.isArray(raw)) {
    for (const x of raw) {
      const o = x as { field?: unknown; value?: unknown } | null
      if (!o || typeof o !== "object" || typeof o.field !== "string" || o.value === undefined) return { error: "칸 목록은 [{ field, value }] 모양입니다" }
      list.push([o.field, o.value])
    }
  } else if (typeof raw === "object") list.push(...Object.entries(raw))
  else return { error: "칸 목록은 [{ field, value }] 모양입니다" }
  const seen = new Set<string>()
  for (const [k] of list) {
    if (seen.has(k)) return { error: `칸이 두 번 나옵니다: ${k}` }
    seen.add(k)
  }
  return list
}

export interface ArgSchema {
  type?: string
  enum?: readonly string[]
}

/** 글로 온 값을 도구 인자 타입으로 — 바꿀 수 없으면 null */
function coerce(v: unknown, schema: ArgSchema): { value: unknown } | null {
  const t = schema.type
  if (t === "integer" || t === "number") {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replaceAll(",", "")) : NaN
    return Number.isFinite(n) && (t === "number" || Number.isInteger(n)) ? { value: n } : null
  }
  if (t === "boolean") return v === true || v === "true" ? { value: true } : v === false || v === "false" ? { value: false } : null
  if (t === "array") {
    if (Array.isArray(v)) return { value: v }
    try {
      const j: unknown = JSON.parse(String(v))
      return Array.isArray(j) ? { value: j } : null
    } catch {
      return null
    }
  }
  if (typeof v === "string") return { value: v }
  return typeof v === "number" || typeof v === "boolean" ? { value: String(v) } : null
}

/** 선택지 키 → 기존 값. 기존 값이 그대로 와도 받는다 */
const optionValue = (f: FieldDef | undefined, v: unknown) =>
  f?.optionSetKey && typeof v === "string" ? (toLegacyOption(f.optionSetKey, v.trim()) ?? v.trim()) : v

/**
 * 입력 → 기존 도구 인자. 적지 않은 키 · 타입이 안 맞는 값 · 도구가 안 받는 선택지는 오류.
 * lookup 은 { refColumn } 자리에서 가리키는 행의 값을 준다. undefined 면 온 값 그대로 — 이름으로 준 것은 도구가 찾는다.
 */
export async function toToolArgs(
  def: TypeDef,
  action: ActionDef,
  input: [string, unknown][],
  schema: Readonly<Record<string, ArgSchema>>,
  lookup: (typeKey: string, id: string, column: string) => Promise<string | undefined>
): Promise<{ args: Record<string, unknown> } | { error: string }> {
  const m = argsOf(def.key, action.key)
  if (!m) return { error: `「${def.key}.${action.key}」 는 run_action 으로 부를 수 없습니다 — ${action.tool} 을(를) 쓰세요` }
  const args: Record<string, unknown> = {}
  for (const [key, raw] of input) {
    const target = key === "id" ? m.id : (m.fields?.[key] ?? (m.extra?.includes(key) ? key : undefined))
    if (!target) return { error: `「${key}」 는 받지 않는 칸입니다 — ${inputKeys(action, m).join(", ")}` }
    const f = m.fields?.[key] ? def.fields.find((x) => x.key === key) : undefined
    const arg = typeof target === "string" ? target : target.arg
    let value = optionValue(f, raw)
    if (typeof target !== "string" && typeof value === "string" && value.trim()) {
      value = (await lookup(key === "id" ? def.key : f!.refTypeKey!, value.trim(), target.refColumn)) ?? value
    }
    const s = schema[arg] ?? {}
    const c = coerce(value, s)
    if (!c) return { error: `「${key}」 값의 모양이 맞지 않습니다(${s.type ?? "string"})` }
    if (s.enum && !s.enum.includes(String(c.value))) return { error: `「${key}」 에 쓸 수 없는 값입니다: ${String(c.value)} — ${s.enum.join(" · ")}` }
    args[arg] = c.value
  }
  if (needsId(action, m) && !input.some(([k, v]) => k === "id" && String(v).trim())) return { error: "id 가 필요합니다 — list_objects 줄의 [ ] 안 값" }
  return { args: { ...args, ...m.fixed } }
}
