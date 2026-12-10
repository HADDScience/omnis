// 옴니스 코어 일반 읽기 — describe_type · list_objects · get_object 의 본체(P5).
// 등록한 유형이면 무엇이든 같은 세 도구로 읽는다. 유형을 하나 더 등록해도 도구 수는 그대로다(계획 §2-6).
// 계획: mydocs/plans/2026-11-27-ontology-phase1.md §7-2 · §2-4. 시험: lib/objects/read.test.ts(음성 권한 시험 포함)
//
// - 모든 결과는 canSee(lib/objects/access.ts)를 지난다: 유형 · 행 · 이웃(ref) · 값 이력 · 근거.
// - 못 보는 것과 없는 것은 같은 말로 답한다. 가린 개수도 말하지 않는다 — 있다는 사실도 새면 안 된다.
// - 데이터는 ObjectStore 로 읽는다. 운영은 lib/objects/store.ts(prisma), 시험은 메모리 저장소.
// - 값은 옴니스 코어 말로 돌려준다: 칸 키 · 선택지 키(이름표를 괄호로). 기존 값(GRANT 등)은 보이지 않는다.
import { argsOf, inputKeys } from "./action-map"
import type { FieldDef, OptionSetDef, ActionDef, TypeDef } from "./define"
import { DATA_TYPE_LABEL } from "./define"
import { OBJECT_TYPES, OPTION_SET_MAP } from "./index"
import { canSee, canSeeRow, canSeeType, historyTokens, visibleColumnValues, type Viewer } from "./access"

export type Row = Record<string, unknown>

export const FILTER_OPS = ["eq", "ne", "in", "contains", "gte", "lte", "is_empty"] as const
export type FilterOp = (typeof FILTER_OPS)[number]

/** 칼럼 기준으로 바꾼 거르기 하나 — 값은 칼럼 타입으로 바꿔 둔다 */
export interface ColumnFilter {
  column: string
  op: FilterOp
  /** in 은 배열, is_empty 는 boolean */
  value: unknown
  /** 문자열 칼럼인가(is_empty 가 빈 문자열도 본다 · contains 를 쓸 수 있다) */
  stringy: boolean
}

export interface ObjectQuery {
  filters: ColumnFilter[]
  /** 공개 범위로 미리 거르기(column 유형) — 이 칼럼 값만 */
  allow: { column: string; values: string[] } | null
  /** 이 중 하나라도 맞으면(OR) — 화면 검색(queryRows)만 쓴다. 비었거나 없으면 거르지 않는다 */
  anyOf?: ColumnFilter[]
  orderBy: { column: string; dir: "asc" | "desc" }[]
  skip: number
  take: number
}

export interface RevisionRow {
  fieldKey: string | null
  op: string
  value: unknown
  prevValue: unknown
  authorKind: string
  createdAt: Date
}

export interface EvidenceRow {
  fieldKey: string | null
  sourceKind: string
  sourceId: string
  quote: string | null
  visibility: string[]
  capturedAt: Date
  goneAt: Date | null
}

/** 데이터를 읽는 곳 — 권한은 보지 않는다(권한은 이 파일이 본다) */
export interface ObjectStore {
  list(def: TypeDef, q: ObjectQuery): Promise<Row[]>
  get(def: TypeDef, id: string): Promise<Row | null>
  /** 최근 것부터 */
  revisions(def: TypeDef, id: string, take: number): Promise<RevisionRow[]>
  evidence(def: TypeDef, id: string, take: number): Promise<EvidenceRow[]>
  /** table:<표> 연결의 상대 — 이름표만 */
  linked(def: TypeDef, via: string, id: string): Promise<{ id: string; label: string }[]>
  /**
   * 이름 — 등록 전 유형(card_category · task · project · product)과 사람(member) · 방(room) · 지식재산권 대상(trademark · patent)의 id → 이름.
   * 못 찾은 id 는 빠진다. 없으면(시험 저장소) 이름을 풀지 않는다
   */
  names?(kind: NameKind, ids: string[]): Promise<Map<string, string>>
}

/** 이름을 풀 수 있는 대상 */
export type NameKind = "member" | "room" | "task" | "project" | "card_category" | "product" | "trademark" | "patent"
const NAME_KINDS: ReadonlySet<string> = new Set<NameKind>(["member", "room", "task", "project", "card_category", "product", "trademark", "patent"])

/**
 * 유형 정의에 ref 로 적지 않은 글 칸 중 다른 대상의 id 를 담은 칸 — 이름을 풀 곳.
 * 유형 정의(코드 정본)를 고치면 정의 버전이 바뀌므로, 읽기 층에서만 안다. 행마다 다르면 함수(지식재산권 대상은 종류 칸을 본다)
 */
const TEXT_ID_FIELDS: Record<string, NameKind | ((row: Row) => NameKind | null)> = {
  "meeting.room_id": "room",
  "meeting.task_id": "task",
  "ip_progress.entity_id": (row) => (row.entity_kind === "trademark" || row.entity_kind === "patent" ? row.entity_kind : null),
}

/**
 * 이 칸 값이 가리키는 대상의 이름 종류 — 사람 칸, 등록 전 유형을 가리키는 ref 칸, TEXT_ID_FIELDS. 아니면 null.
 * 등록한 유형을 가리키는 ref 는 여기서 풀지 않는다(refShown 이 그 대상의 canSee 를 지나 제목을 읽는다)
 */
export function nameKindOf(ctx: Pick<ReadCtx, "types">, def: TypeDef, f: FieldDef, row: Row): NameKind | null {
  if (f.dataType === "person") return "member"
  if (f.dataType === "ref") {
    const registered = (ctx.types ?? OBJECT_TYPES).some((t) => t.key === f.refTypeKey)
    return !registered && f.refTypeKey && NAME_KINDS.has(f.refTypeKey) ? (f.refTypeKey as NameKind) : null
  }
  const src = TEXT_ID_FIELDS[`${def.key}.${f.key}`]
  return typeof src === "function" ? src(row) : (src ?? null)
}

/** 이름 표 — 「종류:id」 → 이름. 한 번 부를 때 같은 종류를 모아 한 번에 읽는다 */
type Names = Map<string, string>

async function loadNames(ctx: ReadCtx, def: TypeDef, rows: Row[]): Promise<Names> {
  const out: Names = new Map()
  if (!ctx.store.names) return out
  const want = new Map<NameKind, Set<string>>()
  for (const row of rows)
    for (const f of def.fields) {
      if (!f.column) continue
      const raw = row[f.column]
      if (raw === null || raw === undefined || raw === "") continue
      const kind = nameKindOf(ctx, def, f, row)
      if (!kind) continue
      if (!want.has(kind)) want.set(kind, new Set())
      want.get(kind)!.add(String(raw))
    }
  for (const [kind, ids] of want) {
    const got = await ctx.store.names(kind, [...ids])
    for (const [id, name] of got) out.set(`${kind}:${id}`, name)
  }
  return out
}

export interface ReadCtx {
  viewer: Viewer
  store: ObjectStore
  /** 시험이 바꾼다. 기본은 등록한 유형 */
  types?: readonly TypeDef[]
  sets?: ReadonlyMap<string, OptionSetDef>
}

export type ReadResult = { text: string } | { error: string }

export const LIST_DEFAULT = 20
export const LIST_MAX = 50
const HISTORY_MAX = 20
const EVIDENCE_MAX = 20
const VALUE_MAX = 600

const NO_TYPE = (key: string) =>
  `「${key}」 유형이 없습니다. describe_type 을 type 없이 불러 볼 수 있는 유형을 고르세요.`
const NOT_FOUND = "그 대상을 찾지 못했습니다(없거나 볼 수 없습니다)."

function typesOf(ctx: ReadCtx) {
  return ctx.types ?? OBJECT_TYPES
}
function setsOf(ctx: ReadCtx) {
  return ctx.sets ?? OPTION_SET_MAP
}

/** 볼 수 있는 유형 — 못 보는 유형은 없는 것과 같다 */
function visibleType(ctx: ReadCtx, key: unknown): TypeDef | null {
  if (typeof key !== "string") return null
  const def = typesOf(ctx).find((t) => t.key === key)
  return def && canSeeType(ctx.viewer, def) ? def : null
}

const titleField = (def: TypeDef) => def.fields.find((f) => f.frame === "title")!

// ─── 값 보이기 ────────────────────────────────────────────────────

const ymd = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))

/** 칼럼 값 → 옴니스 코어 값(사람이 읽는 글). 빈 값은 null */
export function showValue(f: FieldDef, raw: unknown, sets: ReadonlyMap<string, OptionSetDef>): string | null {
  if (raw === null || raw === undefined || raw === "") return null
  if (Array.isArray(raw)) {
    if (!raw.length) return null
    return raw.map((x) => showValue({ ...f, dataType: f.dataType === "multi_option" ? "option" : f.dataType }, x, sets) ?? "").join(", ")
  }
  switch (f.dataType) {
    case "option":
    case "multi_option": {
      const o = f.optionSetKey ? sets.get(f.optionSetKey)?.options.find((x) => x.legacyValue === raw) : undefined
      return o ? `${o.key}(${o.label})` : String(raw)
    }
    case "date":
      return ymd(raw)
    case "datetime":
      return raw instanceof Date ? raw.toISOString() : String(raw)
    case "money_krw":
      return `${Number(raw).toLocaleString("ko-KR")}원`
    case "bool":
      return raw ? "예" : "아니오"
    default: {
      const s = String(raw)
      return s.length > VALUE_MAX ? `${s.slice(0, VALUE_MAX)}…` : s
    }
  }
}

/** 이력 · 근거의 값(이미 옴니스 코어 값 — 선택지 키 · 문자열 금액) */
function showStored(f: FieldDef | undefined, v: unknown, sets: ReadonlyMap<string, OptionSetDef>): string {
  if (v === null || v === undefined || v === "") return "(빈 값)"
  if (f && (f.dataType === "option" || f.dataType === "multi_option") && f.optionSetKey) {
    const o = sets.get(f.optionSetKey)?.options.find((x) => x.key === v)
    if (o) return `${o.key}(${o.label})`
  }
  if (f?.dataType === "money_krw") return `${Number(v).toLocaleString("ko-KR")}원`
  if (f?.dataType === "date") return ymd(v)
  const s = typeof v === "string" ? v : JSON.stringify(v)
  return s.length > 200 ? `${s.slice(0, 200)}…` : s
}

// ─── describe_type ───────────────────────────────────────────────

export async function describeType(args: Record<string, unknown>, ctx: ReadCtx): Promise<ReadResult> {
  const sets = setsOf(ctx)
  if (args.type === undefined || args.type === null || args.type === "") {
    const visible = typesOf(ctx).filter((t) => canSeeType(ctx.viewer, t))
    if (!visible.length) return { text: "볼 수 있는 유형이 없습니다." }
    return {
      text: [
        `옴니스 코어 유형 ${visible.length}개 — list_objects · get_object 의 type 에 키를 넣는다.`,
        ...visible.map((t) => `- ${t.key} · ${t.label} — ${t.llmDescription}`),
      ].join("\n"),
    }
  }
  const def = visibleType(ctx, args.type)
  if (!def) return { error: NO_TYPE(String(args.type)) }

  const fieldLine = (f: FieldDef) => {
    const bits = [`${f.key} · ${f.label} · ${DATA_TYPE_LABEL[f.dataType]}`]
    if (f.optionSetKey) {
      const set = sets.get(f.optionSetKey)
      if (set) bits.push(`선택지 ${set.options.map((o) => `${o.key}(${o.label})`).join(" · ")}`)
    }
    if (f.refTypeKey) bits.push(`→ ${f.refTypeKey}`)
    const flags = [f.frame && `틀 ${f.frame}`, f.required && "필수", f.filterable && "거르기", f.sortable && "정렬", f.readOnly && "읽기 전용"].filter(Boolean)
    if (flags.length) bits.push(flags.join(" · "))
    if (f.llmDescription) bits.push(f.llmDescription)
    return `- ${bits.join(" · ")}`
  }
  // 못 보는 유형을 가리키는 칸은 칸째 뺀다 — 그 유형이 있다는 것도 알리지 않는다
  const hiddenRef = (f: FieldDef) => {
    const to = f.refTypeKey ? typesOf(ctx).find((t) => t.key === f.refTypeKey) : undefined
    return !!to && !canSeeType(ctx.viewer, to)
  }
  const fields = def.fields.filter((f) => !hiddenRef(f))
  const filterable = fields.filter((f) => f.filterable).map((f) => f.key)
  const sortable = fields.filter((f) => f.sortable).map((f) => f.key)
  const lines = [
    `${def.key} · ${def.label}`,
    def.llmDescription,
    `예: ${def.examples.map((e) => `「${e.text}」${e.note ? `(${e.note})` : ""}`).join(" · ")}`,
    "",
    "칸:",
    ...fields.map(fieldLine),
    "",
    `거를 수 있는 칸: ${filterable.join(", ") || "없음"} · 연산 ${FILTER_OPS.join(" · ")}(value 는 늘 문자열, in 은 쉼표로 나눈다, is_empty 는 "true" · "false")`,
    `정렬할 수 있는 칸: ${sortable.join(", ") || "없음"}(앞에 - 를 붙이면 내림차순)`,
  ]
  if (def.links?.length) lines.push("", "연결:", ...def.links.map((l) => `- ${l.key} · ${l.label} → ${l.toType}`))
  if (def.actions.length)
    lines.push("", "동작(쓰기는 이 기존 도구로, 또는 run_action):", ...def.actions.map((a) => `- ${a.key} · ${a.label} → ${a.tool}${a.risk === "destructive" ? " (되돌리기 어려움)" : ""}${actionInput(def, a)}`))
  return { text: lines.join("\n") }
}

/** 그 동작이 run_action 으로 받는 입력 칸 — 못 부르는 동작이면 빈 글. 못 보는 유형을 가리키는 칸은 describeType 의 칸 목록에서도 빠진다 */
function actionInput(def: TypeDef, a: ActionDef): string {
  const m = argsOf(def.key, a.key)
  return m ? ` · 입력 ${inputKeys(a, m).join(", ")}` : ""
}

// ─── list_objects ────────────────────────────────────────────────

function parseScalar(f: FieldDef, raw: string, sets: ReadonlyMap<string, OptionSetDef>): unknown {
  const s = raw.trim()
  switch (f.dataType) {
    case "option":
    case "multi_option": {
      const set = f.optionSetKey ? sets.get(f.optionSetKey) : undefined
      const o = set?.options.find((x) => x.key === s || x.label === s)
      if (!o) throw new Error(`${f.key} 의 선택지가 아닙니다: 「${s}」 — ${set?.options.map((x) => x.key).join(" · ")}`)
      return o.legacyValue ?? o.key
    }
    case "date":
    case "datetime": {
      if (!/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) throw new Error(`${f.key} 는 YYYY-MM-DD 로 주세요: 「${s}」`)
      const d = new Date(s.length === 10 ? `${s}T00:00:00Z` : s)
      if (Number.isNaN(d.getTime())) throw new Error(`${f.key} 날짜를 읽지 못했습니다: 「${s}」`)
      return d
    }
    case "number": {
      const n = Number(s.replace(/,/g, ""))
      if (!Number.isFinite(n)) throw new Error(`${f.key} 는 숫자로 주세요: 「${s}」`)
      return n
    }
    case "money_krw": {
      const t = s.replace(/[,원\s]/g, "")
      if (!/^-?\d+$/.test(t)) throw new Error(`${f.key} 는 원 단위 정수로 주세요: 「${s}」`)
      return BigInt(t)
    }
    case "bool":
      if (s !== "true" && s !== "false") throw new Error(`${f.key} 는 "true" · "false" 로 주세요`)
      return s === "true"
    default:
      return s
  }
}

const STRINGY = new Set(["text", "longtext", "url", "ref", "person", "file"])
const ORDERABLE_OPS: Record<FilterOp, (f: FieldDef) => boolean> = {
  eq: () => true,
  ne: () => true,
  in: () => true,
  is_empty: () => true,
  contains: (f) => STRINGY.has(f.dataType),
  gte: (f) => ["number", "money_krw", "date", "datetime"].includes(f.dataType),
  lte: (f) => ["number", "money_krw", "date", "datetime"].includes(f.dataType),
}

/** 도구 입력(filters) → 칼럼 거르기. 어긋나면 던진다 — 부르는 쪽이 오류 글로 바꾼다 */
export function toColumnFilters(def: TypeDef, raw: unknown, sets: ReadonlyMap<string, OptionSetDef>, opts: { inMax?: number } = {}): ColumnFilter[] {
  const inMax = opts.inMax ?? 30
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error("filters 는 [{ field, op, value }] 배열입니다")
  if (raw.length > 10) throw new Error("filters 는 10개까지입니다")
  return raw.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>
    const key = String(r.field ?? "")
    const f = def.fields.find((y) => y.key === key)
    if (!f || !f.filterable || !f.column)
      throw new Error(`거를 수 없는 칸: 「${key}」 — ${def.key} 에서 거를 수 있는 칸: ${def.fields.filter((y) => y.filterable).map((y) => y.key).join(", ")}`)
    const op = String(r.op ?? "eq") as FilterOp
    if (!(FILTER_OPS as readonly string[]).includes(op)) throw new Error(`모르는 연산: 「${op}」 — ${FILTER_OPS.join(" · ")}`)
    if (!ORDERABLE_OPS[op](f)) throw new Error(`${f.key}(${DATA_TYPE_LABEL[f.dataType]})에는 ${op} 를 쓸 수 없습니다`)
    const v = r.value === undefined || r.value === null ? "" : String(r.value)
    const stringy = STRINGY.has(f.dataType)
    if (op === "is_empty") return { column: f.column, op, value: v.trim() !== "false", stringy }
    if (!v.trim()) throw new Error(`${f.key} ${op} 의 value 가 비었습니다`)
    if (op === "in") {
      const parts = v.split(",").map((p) => p.trim()).filter(Boolean)
      if (!parts.length || parts.length > inMax) throw new Error(`in 은 쉼표로 나눈 값 1~${inMax}개입니다`)
      return { column: f.column, op, value: parts.map((p) => parseScalar(f, p, sets)), stringy }
    }
    return { column: f.column, op, value: op === "contains" ? v.trim() : parseScalar(f, v, sets), stringy }
  })
}

function toOrderBy(def: TypeDef, sort: unknown): ObjectQuery["orderBy"] {
  const tail = [{ column: "id", dir: "asc" as const }]
  if (typeof sort === "string" && sort.trim()) {
    const desc = sort.trim().startsWith("-")
    const key = sort.trim().replace(/^-/, "")
    const f = def.fields.find((x) => x.key === key)
    if (!f || !f.sortable || !f.column)
      throw new Error(`정렬할 수 없는 칸: 「${key}」 — ${def.fields.filter((x) => x.sortable).map((x) => x.key).join(", ") || "없음"}`)
    return [{ column: f.column, dir: desc ? "desc" : "asc" }, ...tail]
  }
  const starts = def.fields.find((f) => f.frame === "startsOn" && f.sortable && f.column)
  if (starts) return [{ column: starts.column!, dir: "desc" }, ...tail]
  return [{ column: titleField(def).column!, dir: "asc" }, ...tail]
}

/** 목록 한 줄에 보일 칸 — 틀 칸(제목 빼고) + 요청한 칸 */
function listFields(def: TypeDef, want: unknown): FieldDef[] {
  const frame = def.fields.filter((f) => f.frame && f.frame !== "title")
  if (want === undefined || want === null) return frame
  if (!Array.isArray(want)) throw new Error("fields 는 칸 키 배열입니다")
  const extra = want.map((k) => {
    const f = def.fields.find((x) => x.key === String(k))
    if (!f) throw new Error(`없는 칸: 「${String(k)}」 — describe_type 으로 칸을 보세요`)
    return f
  })
  return [...frame, ...extra.filter((f) => !frame.includes(f) && f.frame !== "title")]
}

/**
 * ref 칸 값 → 보일 글. 등록한 유형이면 그 대상도 canSee 를 지나야 「[유형:id] 제목」 으로 보이고, 못 보면 null(칸째 뺀다).
 * 등록 전 유형(PLANNED_TYPES)은 「유형:id」 만. cache 는 한 번 부를 때 같은 대상을 다시 읽지 않게(목록 50줄이 같은 기관을 가리킬 때)
 */
async function refShown(ctx: ReadCtx, f: FieldDef, refId: string, cache?: Map<string, string | null>, names?: Names): Promise<string | null> {
  const key = `${f.refTypeKey}:${refId}`
  if (cache?.has(key)) return cache.get(key)!
  const refDef = typesOf(ctx).find((x) => x.key === f.refTypeKey)
  let shown: string | null
  if (!refDef) {
    const name = names?.get(key)
    shown = name ? `[${key}] ${name}` : key
  } else if (!canSeeType(ctx.viewer, refDef)) shown = null
  else {
    const n = await ctx.store.get(refDef, refId)
    shown = n && canSeeRow(ctx.viewer, refDef, n) ? `[${key}] ${String(n[titleField(refDef).column!] ?? "")}` : null
  }
  cache?.set(key, shown)
  return shown
}

/** 사람 · 방 · 업무 같은 id 칸 → 「이름 [종류:id]」(도구 글 — id 는 거르기에 다시 쓴다). 이름을 못 찾으면 id 만 */
function namedText(ctx: ReadCtx, def: TypeDef, f: FieldDef, row: Row, names: Names): string | null {
  const raw = row[f.column!]
  if (raw === null || raw === undefined || raw === "") return null
  const kind = nameKindOf(ctx, def, f, row)
  const name = kind ? names.get(`${kind}:${String(raw)}`) : undefined
  return name ? `${name} [${kind}:${String(raw)}]` : String(raw)
}

async function line(ctx: ReadCtx, def: TypeDef, row: Row, fields: FieldDef[], sets: ReadonlyMap<string, OptionSetDef>, cache: Map<string, string | null>, names: Names): Promise<string> {
  const t = titleField(def)
  const bits: string[] = []
  for (const f of fields) {
    const raw = row[f.column!]
    const v =
      f.dataType === "ref"
        ? raw
          ? await refShown(ctx, f, String(raw), cache, names)
          : null
        : nameKindOf(ctx, def, f, row)
          ? namedText(ctx, def, f, row, names)
          : showValue(f, raw, sets)
    if (v !== null) bits.push(`${f.key}: ${v}`)
  }
  return `- [${String(row.id)}] ${String(row[t.column!] ?? "(제목 없음)")}${bits.length ? ` · ${bits.join(" · ")}` : ""}`
}

async function linesOf(ctx: ReadCtx, def: TypeDef, rows: Row[], fields: FieldDef[], sets: ReadonlyMap<string, OptionSetDef>): Promise<string[]> {
  const cache = new Map<string, string | null>()
  const names = await loadNames(ctx, def, rows)
  const out: string[] = []
  for (const r of rows) out.push(await line(ctx, def, r, fields, sets, cache, names))
  return out
}

export async function listObjects(args: Record<string, unknown>, ctx: ReadCtx): Promise<ReadResult> {
  const sets = setsOf(ctx)
  const def = visibleType(ctx, args.type)
  if (!def) return { error: NO_TYPE(String(args.type ?? "")) }
  let filters: ColumnFilter[], orderBy: ObjectQuery["orderBy"], fields: FieldDef[]
  try {
    filters = toColumnFilters(def, args.filters, sets)
    orderBy = toOrderBy(def, args.sort)
    fields = listFields(def, args.fields)
  } catch (e) {
    return { error: (e as Error).message }
  }
  const limit = Math.min(LIST_MAX, Math.max(1, Math.floor(Number(args.limit) || LIST_DEFAULT)))
  const skip = Math.max(0, Math.floor(Number(args.cursor) || 0))

  const visSet = def.fields.find((f) => f.frame === "visibility")?.optionSetKey
  const allow = visibleColumnValues(def, ctx.viewer, (visSet && sets.get(visSet)?.options) || [])
  if (allow && !allow.values.length) return { text: `${def.label} — 조건에 맞는 것이 없습니다.` }

  const rows = await ctx.store.list(def, { filters, allow, orderBy, skip, take: limit + 1 })
  const more = rows.length > limit
  // DB 에서 미리 걸렀어도 행마다 다시 본다 — 미리 거르기가 틀려도 새지 않게
  const shown = rows.slice(0, limit).filter((r) => canSeeRow(ctx.viewer, def, r))
  if (!shown.length) return { text: `${def.label} — 조건에 맞는 것이 없습니다.` }
  const sortNote = orderBy[0].column === "id" ? "" : ` · 정렬 ${def.fields.find((f) => f.column === orderBy[0].column)?.key ?? orderBy[0].column} ${orderBy[0].dir === "desc" ? "내림차순" : "오름차순"}`
  return {
    text: [
      `${def.label}(${def.key}) ${skip + 1}–${skip + shown.length}번째${sortNote} — 한 건 전체는 get_object(type: "${def.key}", id)`,
      ...(await linesOf(ctx, def, shown, fields, sets)),
      ...(more ? [`다음 쪽: cursor "${skip + limit}"`] : []),
    ].join("\n"),
  }
}

// ─── 화면 읽기 — list_objects · get_object 와 같은 길, 글 대신 행 ───────────

export interface RowQuery {
  type: string
  /** list_objects 의 filters 와 같은 모양 — 모두 맞아야(AND) */
  filters?: unknown
  /** 같은 모양 — 하나라도 맞으면(OR). 화면 검색 칸 하나로 여러 칸을 찾을 때 */
  anyOf?: unknown
  /** list_objects 의 sort 와 같다 */
  sort?: string
  skip?: number
  /** 1~100 */
  take?: number
  /** in 의 값 상한(기본 30) — 화면이 찾은 id 목록을 넘길 때 늘린다 */
  inMax?: number
}

export type RowsResult = { def: TypeDef; rows: Row[]; more: boolean } | { error: string }

/**
 * 화면 API 가 쓰는 목록 — 유형 권한 · 거르기 · 공개 범위 미리 거르기 · 행마다 canSeeRow 를 list_objects 와 똑같이 지난다.
 * 못 보는 유형은 없는 유형과 같은 오류다. 행은 칼럼 이름 그대로(값 바꾸기는 부르는 쪽이 한다)
 */
export async function queryRows(q: RowQuery, ctx: ReadCtx): Promise<RowsResult> {
  const sets = setsOf(ctx)
  const def = visibleType(ctx, q.type)
  if (!def) return { error: NO_TYPE(String(q.type ?? "")) }
  let filters: ColumnFilter[], anyOf: ColumnFilter[], orderBy: ObjectQuery["orderBy"]
  try {
    filters = toColumnFilters(def, q.filters, sets, { inMax: q.inMax })
    anyOf = toColumnFilters(def, q.anyOf, sets, { inMax: q.inMax })
    orderBy = toOrderBy(def, q.sort)
  } catch (e) {
    return { error: (e as Error).message }
  }
  const take = Math.min(100, Math.max(1, Math.floor(Number(q.take) || LIST_DEFAULT)))
  const skip = Math.max(0, Math.floor(Number(q.skip) || 0))
  const visSet = def.fields.find((f) => f.frame === "visibility")?.optionSetKey
  const allow = visibleColumnValues(def, ctx.viewer, (visSet && sets.get(visSet)?.options) || [])
  if (allow && !allow.values.length) return { def, rows: [], more: false }
  const rows = await ctx.store.list(def, { filters, anyOf, allow, orderBy, skip, take: take + 1 })
  const more = rows.length > take
  // DB 에서 미리 걸렀어도 행마다 다시 본다 — 미리 거르기가 틀려도 새지 않게
  return { def, rows: rows.slice(0, take).filter((r) => canSeeRow(ctx.viewer, def, r)), more }
}

/** 화면 API 가 쓰는 한 건 — 못 보는 것과 없는 것은 같은 null */
export async function getRow(type: string, id: string, ctx: ReadCtx): Promise<{ def: TypeDef; row: Row } | null> {
  const def = visibleType(ctx, type)
  if (!def || !id) return null
  const row = await ctx.store.get(def, id)
  return row && canSeeRow(ctx.viewer, def, row) ? { def, row } : null
}

// ─── get_object ──────────────────────────────────────────────────

const INCLUDES = ["links", "history", "evidence"] as const
type Include = (typeof INCLUDES)[number]

const kstStamp = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ")

export async function getObject(args: Record<string, unknown>, ctx: ReadCtx): Promise<ReadResult> {
  const sets = setsOf(ctx)
  const def = visibleType(ctx, args.type)
  if (!def) return { error: NO_TYPE(String(args.type ?? "")) }
  const id = typeof args.id === "string" ? args.id.trim() : ""
  if (!id) return { error: "id 를 주세요(list_objects 의 [ ] 안 값)." }
  let include: Include[] = []
  if (args.include !== undefined && args.include !== null) {
    if (!Array.isArray(args.include)) return { error: `include 는 ${INCLUDES.join(" · ")} 중에서 고른 배열입니다` }
    const bad = args.include.find((x) => !(INCLUDES as readonly string[]).includes(String(x)))
    if (bad !== undefined) return { error: `include 에 쓸 수 없는 값: 「${String(bad)}」 — ${INCLUDES.join(" · ")}` }
    include = [...new Set(args.include.map(String))] as Include[]
  }

  const row = await ctx.store.get(def, id)
  if (!row || !canSeeRow(ctx.viewer, def, row)) return { error: NOT_FOUND }

  const t = titleField(def)
  const names = await loadNames(ctx, def, [row])
  const out = [`${def.label}(${def.key}) [${String(row.id)}] ${String(row[t.column!] ?? "")}`]
  for (const f of def.fields) {
    if (f === t || !f.column) continue
    if (f.dataType === "ref") continue // 아래 「이웃」 에서 권한을 지나 보인다
    const v = nameKindOf(ctx, def, f, row) ? namedText(ctx, def, f, row, names) : showValue(f, row[f.column], sets)
    if (v !== null) out.push(`${f.key} · ${f.label}: ${v}`)
  }

  // 이웃 — ref 칸이 가리키는 대상. 등록한 유형이면 그 대상도 canSee 를 지나야 보인다. 못 보면 칸째 뺀다
  const refs = def.fields.filter((f) => f.dataType === "ref" && f.column && row[f.column])
  for (const f of refs) {
    const v = await refShown(ctx, f, String(row[f.column!]), undefined, names)
    if (v !== null) out.push(`${f.key} · ${f.label}: ${v}`)
  }

  if (include.includes("links"))
    for (const l of def.links ?? []) {
      if (!l.via.startsWith("table:")) continue
      const to = typesOf(ctx).find((x) => x.key === l.toType)
      if (to && !canSeeType(ctx.viewer, to)) continue
      const items = await ctx.store.linked(def, l.via, String(row.id))
      out.push(`${l.key} · ${l.label}: ${items.length ? items.map((x) => x.label).join(", ") : "없음"}`)
    }

  if (include.includes("history")) {
    if (!canSee(ctx.viewer, historyTokens(def, row))) out.push("", "값 이력: 없음")
    else {
      const revs = await ctx.store.revisions(def, String(row.id), HISTORY_MAX)
      out.push("", `값 이력(최근 ${revs.length}건):`)
      if (!revs.length) out.push("- 없음 — 옴니스 코어가 변경을 잡기 시작한 뒤의 것만 남는다")
      for (const r of revs) {
        const f = r.fieldKey ? def.fields.find((x) => x.key === r.fieldKey) : undefined
        const what =
          r.op === "update" && r.fieldKey ? `${r.fieldKey}: ${showStored(f, r.prevValue, sets)} → ${showStored(f, r.value, sets)}` : r.op === "create" ? "만듦" : r.op === "delete" ? "지움" : r.op
        out.push(`- ${kstStamp(r.createdAt)} · ${r.authorKind} · ${what}`)
      }
    }
  }

  if (include.includes("evidence")) {
    const evs = canSee(ctx.viewer, historyTokens(def, row)) ? await ctx.store.evidence(def, String(row.id), EVIDENCE_MAX) : []
    // 근거는 원천의 범위(방 · 그룹)를 더해 하나씩 본다 — 못 보는 근거는 개수도 말하지 않는다
    const ok = evs.filter((e) => canSee(ctx.viewer, historyTokens(def, row, e.visibility)))
    out.push("", ok.length ? `근거(${ok.length}건):` : "근거: 없음")
    for (const e of ok)
      out.push(`- ${e.fieldKey ?? "전체"} · ${e.sourceKind}:${e.sourceId}${e.goneAt ? " · 원천이 지워짐" : ""}${e.quote ? ` · 「${e.quote}」` : ""}`)
  }
  return { text: out.join("\n") }
}

// ─── 화면 읽기(회사 정보 탭) ─────────────────────────────────────
// 도구 세 개와 같은 권한 길을 지난다: visibleType(canSeeType) → canSeeRow → refShown(이웃도 canSee) → historyTokens.
// 다른 점은 글이 아니라 칸별 값을 돌려준다는 것뿐이다. 칸은 유형 정의 그대로 빠짐없이(빈 칸도 null 로).
// 시험: lib/objects/browse.test.ts(음성 권한 표를 이 함수로도 지난다)

export interface CellValue {
  text: string
  /** ref 칸 — 볼 수 있는 등록 유형의 대상이면 상세로 가는 자리 */
  ref?: { type: string; id: string }
}

export interface BrowseField {
  key: string
  label: string
  dataType: FieldDef["dataType"]
  dataTypeLabel: string
  frame?: string
  filterable: boolean
  sortable: boolean
  readOnly: boolean
  required: boolean
  refTypeKey?: string
  description?: string
  /** 선택지 칸 — 거르기에 쓰는 키와 이름표 */
  options?: { key: string; label: string }[]
}

export interface BrowseType {
  key: string
  label: string
  description: string
  storage: string
}

/** 이 사람이 볼 수 있는 유형 — 못 보는 유형은 목록에 없다 */
export function browseTypes(ctx: ReadCtx): BrowseType[] {
  return typesOf(ctx)
    .filter((t) => canSeeType(ctx.viewer, t))
    .map((t) => ({ key: t.key, label: t.label, description: t.llmDescription, storage: t.storage }))
}

/** 유형 하나와 그 칸 — 못 보는 유형을 가리키는 칸은 칸째 뺀다(describeType 과 같다). 못 보는 유형이면 null */
export function browseFields(ctx: ReadCtx, type: unknown): { type: BrowseType; fields: BrowseField[] } | null {
  const def = visibleType(ctx, type)
  if (!def) return null
  const sets = setsOf(ctx)
  const fields = def.fields
    .filter((f) => {
      const to = f.refTypeKey ? typesOf(ctx).find((t) => t.key === f.refTypeKey) : undefined
      return !to || canSeeType(ctx.viewer, to)
    })
    .map((f) => ({
      key: f.key,
      label: f.label,
      dataType: f.dataType,
      dataTypeLabel: DATA_TYPE_LABEL[f.dataType],
      ...(f.frame ? { frame: f.frame } : {}),
      filterable: !!(f.filterable && f.column),
      sortable: !!(f.sortable && f.column),
      readOnly: !!f.readOnly,
      required: !!f.required,
      ...(f.refTypeKey ? { refTypeKey: f.refTypeKey } : {}),
      ...(f.llmDescription ? { description: f.llmDescription } : {}),
      ...(f.optionSetKey ? { options: (sets.get(f.optionSetKey)?.options ?? []).map((o) => ({ key: o.key, label: o.label })) } : {}),
    }))
  return { type: { key: def.key, label: def.label, description: def.llmDescription, storage: def.storage }, fields }
}

/** 화면에 보일 값 — 선택지는 이름표, 긴 글은 자르지 않는다(목록은 화면이 줄여 보인다) */
function screenValue(f: FieldDef, raw: unknown, sets: ReadonlyMap<string, OptionSetDef>): string | null {
  if (raw === null || raw === undefined || raw === "") return null
  if (Array.isArray(raw)) {
    if (!raw.length) return null
    return raw.map((x) => screenValue({ ...f, dataType: f.dataType === "multi_option" ? "option" : f.dataType }, x, sets) ?? "").join(", ")
  }
  if ((f.dataType === "option" || f.dataType === "multi_option") && f.optionSetKey) {
    const o = sets.get(f.optionSetKey)?.options.find((x) => x.legacyValue === raw || x.key === raw)
    return o ? o.label : String(raw)
  }
  if (f.dataType === "datetime") return raw instanceof Date ? `${kstStamp(raw)} (KST)` : String(raw)
  if (f.dataType === "longtext" || f.dataType === "text") return typeof raw === "string" ? raw : JSON.stringify(raw)
  if (typeof raw === "object" && !(raw instanceof Date) && typeof raw !== "bigint") return JSON.stringify(raw)
  return showValue({ ...f, maxLength: undefined }, raw, sets)
}

/** ref 칸 값 → 칸 값. 볼 수 없는 대상이면 null(칸을 비운다 — 있다는 것도 말하지 않는다) */
/** 이름을 못 찾은 대상 — 화면에는 id 를 보이지 않는다(지워진 사람 · 방 등) */
export const UNKNOWN_NAME = "(알 수 없음)"

async function refCell(ctx: ReadCtx, f: FieldDef, refId: string, cache: Map<string, string | null>, names: Names): Promise<CellValue | null> {
  const shown = await refShown(ctx, f, refId, cache, names)
  if (shown === null) return null
  const registered = typesOf(ctx).some((t) => t.key === f.refTypeKey)
  if (registered) return { text: shown.replace(/^\[[^\]]+\]\s*/, "") || "(제목 없음)", ref: { type: f.refTypeKey!, id: refId } }
  // 등록 전 유형 — 이름을 풀었으면 이름만, 못 풀면 「알 수 없음」(날 id 를 보이지 않는다)
  return { text: names.get(`${f.refTypeKey}:${refId}`) ?? (ctx.store.names ? UNKNOWN_NAME : shown) }
}

async function cellsOf(ctx: ReadCtx, def: TypeDef, row: Row, cache: Map<string, string | null>, names: Names): Promise<Record<string, CellValue | null>> {
  const sets = setsOf(ctx)
  const out: Record<string, CellValue | null> = {}
  for (const f of def.fields) {
    if (!f.column) {
      out[f.key] = null
      continue
    }
    const raw = row[f.column]
    if (f.dataType === "ref") {
      out[f.key] = raw ? await refCell(ctx, f, String(raw), cache, names) : null
      continue
    }
    const kind = nameKindOf(ctx, def, f, row)
    if (kind && raw !== null && raw !== undefined && raw !== "") {
      out[f.key] = { text: names.get(`${kind}:${String(raw)}`) ?? (ctx.store.names ? UNKNOWN_NAME : String(raw)) }
      continue
    }
    const v = screenValue(f, raw, sets)
    out[f.key] = v === null ? null : { text: v }
  }
  return out
}

export interface BrowseRow {
  id: string
  title: string
  cells: Record<string, CellValue | null>
}

export type BrowseListResult =
  | { ok: true; type: BrowseType; fields: BrowseField[]; rows: BrowseRow[]; skip: number; next: number | null; sort: { key: string; dir: "asc" | "desc" } | null }
  | { ok: false; error: string }

/**
 * 목록 — list_objects 와 같은 입력(filters · sort · cursor · limit)과 같은 권한 길. 칸은 모두 돌려준다(fields 를 고르지 않는다).
 * 못 보는 행은 빼고, 몇 개 뺐는지도 말하지 않는다
 */
export async function browseList(args: Record<string, unknown>, ctx: ReadCtx): Promise<BrowseListResult> {
  const sets = setsOf(ctx)
  const def = visibleType(ctx, args.type)
  const meta = browseFields(ctx, args.type)
  if (!def || !meta) return { ok: false, error: NO_TYPE(String(args.type ?? "")) }
  let filters: ColumnFilter[], orderBy: ObjectQuery["orderBy"]
  try {
    filters = toColumnFilters(def, args.filters, sets)
    orderBy = toOrderBy(def, args.sort)
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
  const limit = Math.min(LIST_MAX, Math.max(1, Math.floor(Number(args.limit) || LIST_DEFAULT)))
  const skip = Math.max(0, Math.floor(Number(args.cursor) || 0))
  const sortField = def.fields.find((f) => f.column === orderBy[0].column && orderBy[0].column !== "id")
  const sort = sortField ? { key: sortField.key, dir: orderBy[0].dir } : null
  const base = { ok: true as const, type: meta.type, fields: meta.fields, skip, sort }

  const visSet = def.fields.find((f) => f.frame === "visibility")?.optionSetKey
  const allow = visibleColumnValues(def, ctx.viewer, (visSet && sets.get(visSet)?.options) || [])
  if (allow && !allow.values.length) return { ...base, rows: [], next: null }

  const rows = await ctx.store.list(def, { filters, allow, orderBy, skip, take: limit + 1 })
  const more = rows.length > limit
  // DB 에서 미리 걸렀어도 행마다 다시 본다 — 미리 거르기가 틀려도 새지 않게
  const shown = rows.slice(0, limit).filter((r) => canSeeRow(ctx.viewer, def, r))
  const t = titleField(def)
  const cache = new Map<string, string | null>()
  const names = await loadNames(ctx, def, shown)
  const out: BrowseRow[] = []
  for (const r of shown) out.push({ id: String(r.id), title: String(r[t.column!] ?? "") || "(제목 없음)", cells: await cellsOf(ctx, def, r, cache, names) })
  // 칸 목록에서 뺀 칸(못 보는 유형을 가리키는 ref)은 값도 돌려주지 않는다
  const keep = new Set(meta.fields.map((f) => f.key))
  for (const r of out) for (const k of Object.keys(r.cells)) if (!keep.has(k)) delete r.cells[k]
  return { ...base, rows: out, next: more ? skip + limit : null }
}

export interface BrowseHistory {
  at: string
  author: string
  fieldKey: string | null
  fieldLabel: string | null
  op: string
  before: string | null
  after: string | null
}

export interface BrowseEvidence {
  fieldKey: string | null
  fieldLabel: string | null
  sourceKind: string
  sourceId: string
  quote: string | null
  capturedAt: string
  gone: boolean
}

export type BrowseDetailResult =
  | {
      ok: true
      type: BrowseType
      fields: BrowseField[]
      row: BrowseRow
      links: { key: string; label: string; toType: string; items: { id: string; label: string }[] }[]
      history: BrowseHistory[] | null
      evidence: BrowseEvidence[]
    }
  | { ok: false; error: string }

/** 한 건 상세 — get_object(include: links · history · evidence) 와 같은 권한 길. 못 보는 것과 없는 것은 같은 답 */
export async function browseDetail(args: { type: unknown; id: unknown }, ctx: ReadCtx): Promise<BrowseDetailResult> {
  const sets = setsOf(ctx)
  const def = visibleType(ctx, args.type)
  const meta = browseFields(ctx, args.type)
  if (!def || !meta) return { ok: false, error: NO_TYPE(String(args.type ?? "")) }
  const id = typeof args.id === "string" ? args.id.trim() : ""
  if (!id) return { ok: false, error: NOT_FOUND }
  const raw = await ctx.store.get(def, id)
  if (!raw || !canSeeRow(ctx.viewer, def, raw)) return { ok: false, error: NOT_FOUND }

  const t = titleField(def)
  const keep = new Set(meta.fields.map((f) => f.key))
  const cells = await cellsOf(ctx, def, raw, new Map(), await loadNames(ctx, def, [raw]))
  for (const k of Object.keys(cells)) if (!keep.has(k)) delete cells[k]
  const row: BrowseRow = { id: String(raw.id), title: String(raw[t.column!] ?? "") || "(제목 없음)", cells }

  const links: { key: string; label: string; toType: string; items: { id: string; label: string }[] }[] = []
  for (const l of def.links ?? []) {
    if (!l.via.startsWith("table:")) continue
    const to = typesOf(ctx).find((x) => x.key === l.toType)
    if (to && !canSeeType(ctx.viewer, to)) continue
    links.push({ key: l.key, label: l.label, toType: l.toType, items: await ctx.store.linked(def, l.via, row.id) })
  }

  const label = (k: string | null) => (k ? (def.fields.find((f) => f.key === k)?.label ?? k) : null)
  let history: BrowseHistory[] | null = null
  if (canSee(ctx.viewer, historyTokens(def, raw))) {
    const revs = await ctx.store.revisions(def, row.id, HISTORY_MAX)
    history = revs.map((r) => {
      const f = r.fieldKey ? def.fields.find((x) => x.key === r.fieldKey) : undefined
      return {
        at: kstStamp(r.createdAt),
        author: r.authorKind,
        fieldKey: r.fieldKey,
        fieldLabel: label(r.fieldKey),
        op: r.op,
        before: r.op === "update" ? showStored(f, r.prevValue, sets) : null,
        after: r.op === "update" || r.op === "create" ? (r.fieldKey ? showStored(f, r.value, sets) : null) : null,
      }
    })
  }

  const evs = canSee(ctx.viewer, historyTokens(def, raw)) ? await ctx.store.evidence(def, row.id, EVIDENCE_MAX) : []
  // 근거는 원천의 범위(방 · 그룹)를 더해 하나씩 본다 — 못 보는 근거는 개수도 말하지 않는다
  const evidence = evs
    .filter((e) => canSee(ctx.viewer, historyTokens(def, raw, e.visibility)))
    .map((e) => ({ fieldKey: e.fieldKey, fieldLabel: label(e.fieldKey), sourceKind: e.sourceKind, sourceId: e.sourceId, quote: e.quote, capturedAt: kstStamp(e.capturedAt), gone: !!e.goneAt }))

  return { ok: true, type: meta.type, fields: meta.fields, row, links, history, evidence }
}
