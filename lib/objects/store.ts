// 옴니스 코어 일반 읽기의 운영 저장소 — 등록 유형이 기대는 테이블을 prisma 로 읽는다(읽기만).
// 권한은 보지 않는다. 권한은 lib/objects/read.ts 가 canSee 로 본다.
import { prisma } from "@/lib/db"
import { Prisma } from "@/generated/prisma/client"
import { backingModel, type Datamodel } from "./backing"
import type { TypeDef } from "./define"
import type { ColumnFilter, EvidenceRow, NameKind, ObjectQuery, ObjectStore, RevisionRow, Row } from "./read"

interface Delegate {
  findMany(a: { where?: unknown; orderBy?: unknown; skip?: number; take?: number }): Promise<Row[]>
  findUnique(a: { where: { id: string } }): Promise<Row | null>
}

/** 등록 유형의 표를 읽는 길 — 목록(거르기 · 정렬 · 쪽) · 한 행 · 전부. 소비기(consumer.ts)도 이것을 쓴다 */
export interface TableReader {
  list(q: ObjectQuery): Promise<Row[]>
  get(id: string): Promise<Row | null>
  all(): Promise<Row[]>
}

function delegateOf(def: TypeDef, model: string): Delegate {
  const d = (prisma as unknown as Record<string, Delegate | undefined>)[model[0].toLowerCase() + model.slice(1)]
  if (!d) throw new Error(`${def.key}: prisma.${model} 가 없다`)
  return d
}

// ─── Prisma 밖 표(ip 스키마) — SQL 로 읽는다 ───
// 표 · 칼럼 이름은 유형 정의에서만 오고(입력에서 오지 않는다) 형식을 다시 확인한 뒤 따옴표로 감싼다. 값은 모두 매개변수다.

const IDENT = /^[a-z_][a-z0-9_]*$/
function ident(name: string): Prisma.Sql {
  if (!IDENT.test(name)) throw new Error(`쓸 수 없는 이름: ${name}`)
  return Prisma.raw(`"${name}"`)
}

/** "ip.progress_entries" → "ip"."progress_entries" */
function tableSql(backing: string): Prisma.Sql {
  const [schema, table] = backing.split(".")
  return Prisma.sql`${ident(schema)}.${ident(table)}`
}

/** 값 → 칼럼 타입에 맞춘 매개변수(날짜는 글로 보내 ::date — 시간대에 따라 하루가 밀리지 않게) */
function paramSql(def: TypeDef, column: string, v: unknown): Prisma.Sql {
  const t = def.fields.find((f) => f.column === column)?.dataType
  if (t === "date") return Prisma.sql`${v instanceof Date ? v.toISOString().slice(0, 10) : String(v)}::date`
  if (t === "datetime") return Prisma.sql`${v instanceof Date ? v.toISOString() : String(v)}::timestamptz`
  if (t === "number" || t === "money_krw") return Prisma.sql`${String(v)}::numeric`
  return Prisma.sql`${String(v)}`
}

/** 거르기 하나 → SQL 조각(whereOf 와 같은 뜻) */
export function sqlWhereOf(def: TypeDef, f: ColumnFilter): Prisma.Sql {
  const c = f.column === "id" ? Prisma.raw(`"id"::text`) : ident(f.column)
  switch (f.op) {
    case "eq":
      return Prisma.sql`${c} = ${paramSql(def, f.column, f.value)}`
    case "ne":
      return Prisma.sql`${c} <> ${paramSql(def, f.column, f.value)}`
    case "in":
      return Prisma.sql`${c} IN (${Prisma.join((f.value as unknown[]).map((v) => paramSql(def, f.column, v)))})`
    case "contains":
      return Prisma.sql`${c}::text ILIKE ${`%${String(f.value).replace(/[\\%_]/g, (m) => `\\${m}`)}%`}`
    case "gte":
      return Prisma.sql`${c} >= ${paramSql(def, f.column, f.value)}`
    case "lte":
      return Prisma.sql`${c} <= ${paramSql(def, f.column, f.value)}`
    case "is_empty": {
      const empty = f.stringy ? Prisma.sql`(${c} IS NULL OR ${c}::text = '')` : Prisma.sql`${c} IS NULL`
      return f.value ? empty : Prisma.sql`NOT ${empty}`
    }
  }
}

function sqlReader(def: TypeDef, backing: string): TableReader {
  const table = tableSql(backing)
  // id 는 uuid 일 수 있다 — 글로 읽고 글로 견준다
  const cols = Prisma.join([Prisma.raw(`"id"::text AS "id"`), ...def.fields.filter((f) => f.column).map((f) => ident(f.column!))])
  return {
    async list(q) {
      const and = q.filters.map((f) => sqlWhereOf(def, f))
      if (q.allow) and.push(sqlWhereOf(def, { column: q.allow.column, op: "in", value: q.allow.values, stringy: true }))
      if (q.anyOf?.length) and.push(Prisma.sql`(${Prisma.join(q.anyOf.map((f) => sqlWhereOf(def, f)), " OR ")})`)
      const where = and.length ? Prisma.sql`WHERE ${Prisma.join(and, " AND ")}` : Prisma.empty
      const order = q.orderBy.length
        ? Prisma.sql`ORDER BY ${Prisma.join(q.orderBy.map((o) => Prisma.sql`${o.column === "id" ? Prisma.raw(`"id"::text`) : ident(o.column)} ${Prisma.raw(o.dir === "desc" ? "DESC" : "ASC")} NULLS LAST`))}`
        : Prisma.empty
      return prisma.$queryRaw<Row[]>`SELECT ${cols} FROM ${table} ${where} ${order} OFFSET ${q.skip} LIMIT ${q.take}`
    },
    async get(id) {
      const rows = await prisma.$queryRaw<Row[]>`SELECT ${cols} FROM ${table} WHERE "id"::text = ${id} LIMIT 1`
      return rows[0] ?? null
    },
    all: () => prisma.$queryRaw<Row[]>`SELECT ${cols} FROM ${table}`,
  }
}

export function tableReader(def: TypeDef): TableReader {
  if (!def.backing) throw new Error(`${def.key}: 기대는 표가 없다`)
  const model = backingModel(def.backing)
  if (!model) return sqlReader(def, def.backing)
  const d = delegateOf(def, model)
  return {
    list: (q) => d.findMany(prismaArgs(q, (c) => nullableColumn(def, c))),
    get: (id) => d.findUnique({ where: { id } }),
    all: () => d.findMany({}),
  }
}

/** 아무 행도 고르지 않는 조건 */
const NOTHING = { id: { in: [] as string[] } }

/** 거르기 하나 → Prisma where 조각. nullable = 칼럼이 비울 수 있나(Prisma 는 비울 수 없는 칼럼에 null 비교를 받지 않는다) */
export function whereOf(f: ColumnFilter, nullable = true): Record<string, unknown> {
  const c = f.column
  switch (f.op) {
    case "eq":
      return { [c]: f.value }
    case "ne":
      // SQL 처럼 빈 값은 「다르다」 에 들지 않는다 — 빈 값까지 보려면 is_empty 를 함께 쓴다
      return { [c]: { not: f.value } }
    case "in":
      return { [c]: { in: f.value } }
    case "contains":
      return { [c]: { contains: f.value, mode: "insensitive" } }
    case "gte":
      return { [c]: { gte: f.value } }
    case "lte":
      return { [c]: { lte: f.value } }
    case "is_empty": {
      // 비울 수 없는 칼럼: 글이면 빈 문자열만, 글이 아니면 빈 것이 있을 수 없다
      if (!nullable && !f.stringy) return f.value ? NOTHING : {}
      const empty = !nullable ? { [c]: "" } : f.stringy ? { OR: [{ [c]: null }, { [c]: "" }] } : { [c]: null }
      return f.value ? empty : { NOT: empty }
    }
  }
}

const DM = Prisma.dmmf.datamodel as unknown as Datamodel

/** 비울 수 있는 칼럼인가 — Prisma 는 비울 수 없는 칼럼에 nulls 정렬을 받지 않는다 */
export function nullableColumn(def: TypeDef, column: string, dm: Datamodel = DM): boolean {
  const model = def.backing ? backingModel(def.backing) : null
  const f = dm.models.find((m) => m.name === model)?.fields.find((x) => x.name === column)
  return !!f && !f.isRequired
}

/** 읽기 쿼리 → Prisma findMany 인자. nullable 은 칼럼 → 비울 수 있나(빈 값은 정렬 끝에) */
export function prismaArgs(q: ObjectQuery, nullable: (column: string) => boolean = () => true) {
  const and = q.filters.map((f) => whereOf(f, nullable(f.column)))
  if (q.allow) and.push({ [q.allow.column]: { in: q.allow.values } })
  if (q.anyOf?.length) and.push({ OR: q.anyOf.map((f) => whereOf(f, nullable(f.column))) })
  return {
    where: and.length ? { AND: and } : {},
    orderBy: q.orderBy.map((o) => ({ [o.column]: nullable(o.column) ? { sort: o.dir, nulls: "last" } : o.dir })),
    skip: q.skip,
    take: q.take,
  }
}

/** table:<표> 연결 — 1단계는 GrantDecisionOwner(담당) 하나. 새 연결은 여기 한 줄 */
const LINKS: Record<string, (id: string) => Promise<{ id: string; label: string }[]>> = {
  "table:GrantDecisionOwner": async (id) =>
    (
      await prisma.grantDecisionOwner.findMany({
        where: { decisionId: id },
        select: { role: true, user: { select: { id: true, name: true } } },
        orderBy: { user: { name: "asc" } },
      })
    ).map((o) => ({ id: o.user.id, label: o.role ? `${o.user.name}(${o.role})` : o.user.name })),
}

type IdName = { id: string; name: string }

/** id → 이름 읽기(종류마다). 권한은 보지 않는다 — read.ts 가 볼 수 있는 행의 칸 값만 넘긴다 */
const NAME_READERS: Record<NameKind, (ids: string[]) => Promise<IdName[]>> = {
  member: (ids) => prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  room: (ids) => prisma.chatRoom.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  task: (ids) => prisma.task.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  project: (ids) => prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  card_category: (ids) => prisma.omnisCategory.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  product: (ids) => prisma.crmProduct.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  trademark: (ids) =>
    prisma.$queryRaw<IdName[]>`SELECT id::text AS id, COALESCE(NULLIF(name_ko, ''), name) AS name FROM ip.trademarks WHERE id::text IN (${Prisma.join(ids)})`,
  patent: (ids) => prisma.$queryRaw<IdName[]>`SELECT id::text AS id, title AS name FROM ip.patents WHERE id::text IN (${Prisma.join(ids)})`,
}

export const prismaObjectStore: ObjectStore = {
  async names(kind, ids) {
    const uniq = [...new Set(ids)].filter(Boolean).slice(0, 500)
    if (!uniq.length) return new Map()
    const rows = await NAME_READERS[kind](uniq)
    return new Map(rows.filter((r) => r.name).map((r) => [String(r.id), r.name]))
  },
  list: (def, q) => tableReader(def).list(q),
  get: (def, id) => tableReader(def).get(id),
  async revisions(def, id, take): Promise<RevisionRow[]> {
    return prisma.objectRevision.findMany({
      where: { typeKey: def.key, objectId: id },
      orderBy: { createdAt: "desc" },
      take,
      select: { fieldKey: true, op: true, value: true, prevValue: true, authorKind: true, createdAt: true },
    })
  },
  async evidence(def, id, take): Promise<EvidenceRow[]> {
    return prisma.evidence.findMany({
      where: { typeKey: def.key, objectId: id },
      orderBy: { capturedAt: "desc" },
      take,
      select: { fieldKey: true, sourceKind: true, sourceId: true, quote: true, visibility: true, capturedAt: true, goneAt: true },
    })
  },
  async linked(def, via, id) {
    const f = LINKS[via]
    if (!f) throw new Error(`${def.key}: 읽는 법을 모르는 연결 ${via}`)
    return f(id)
  },
}
