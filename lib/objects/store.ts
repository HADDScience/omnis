// 옴니스 코어 일반 읽기의 운영 저장소 — 등록 유형이 기대는 테이블을 prisma 로 읽는다(읽기만).
// 권한은 보지 않는다. 권한은 lib/objects/read.ts 가 canSee 로 본다.
import { prisma } from "@/lib/db"
import { Prisma } from "@/generated/prisma/client"
import { backingModel, type Datamodel } from "./backing"
import type { TypeDef } from "./define"
import type { ColumnFilter, EvidenceRow, ObjectQuery, ObjectStore, RevisionRow, Row } from "./read"

interface Delegate {
  findMany(a: { where?: unknown; orderBy?: unknown; skip?: number; take?: number }): Promise<Row[]>
  findUnique(a: { where: { id: string } }): Promise<Row | null>
}

function delegateOf(def: TypeDef): Delegate {
  const model = def.backing ? backingModel(def.backing) : null
  if (!model) throw new Error(`${def.key}: Prisma 밖 표는 아직 읽지 않는다`)
  const d = (prisma as unknown as Record<string, Delegate | undefined>)[model[0].toLowerCase() + model.slice(1)]
  if (!d) throw new Error(`${def.key}: prisma.${model} 가 없다`)
  return d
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

export const prismaObjectStore: ObjectStore = {
  list: (def, q) => delegateOf(def).findMany(prismaArgs(q, (c) => nullableColumn(def, c))),
  get: (def, id) => delegateOf(def).findUnique({ where: { id } }),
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
