// 회사 정보 탭(/omnis)의 조각 — 유형 고르기 · 거르기 · 칸 = 열인 표 · 한 건 상세.
// 데이터는 페이지가 읽기 층(lib/objects/read.ts browse*)에서 받아 넘긴다. 여기서는 그리기만 한다.
// 예쁘기보다 칸을 빠짐없이: 유형 정의의 칸을 모두 열로, 빈 값은 「—」.
import Link from "next/link"
import Form from "next/form"
import { Skeleton } from "@/components/ui/skeleton"
import type { BrowseDetailResult, BrowseField, BrowseRow, BrowseType, CellValue } from "@/lib/objects/read"
import { browseHref, customScreen, detailHref, filterOpsFor, MEETING_SCREEN, sortToggle, type BrowseQuery } from "@/lib/company-info"
import { cn } from "@/lib/utils"

const OP_LABEL: Record<string, string> = { eq: "", contains: "포함", gte: "부터", lte: "까지" }

export function TypePicker({ types, current, q }: { types: BrowseType[]; current: string | null; q: BrowseQuery }) {
  return (
    <nav aria-label="유형" className="flex flex-wrap gap-1.5">
      {types.map((t) => {
        const href = t.key === "meeting" ? MEETING_SCREEN : browseHref({ ...q, filters: [], sort: null }, { type: t.key })
        const active = t.key === current
        return (
          <Link
            key={t.key}
            href={href}
            aria-current={active ? "page" : undefined}
            data-type={t.key}
            className={cn(
              "glass-pill touch-target inline-flex items-center rounded-full px-3 text-[12.5px]",
              active ? "bg-foreground text-background" : "hover:bg-foreground/[0.06]",
            )}
          >
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}

/** 유형 머리 — 이름 · 키 · 저장 방식 · 맞춤 화면 · (지식 카드) 새 카드 */
export function TypeHead({ type }: { type: BrowseType }) {
  const custom = customScreen(type.key)
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="text-[18px] font-semibold tracking-[-0.02em]">{type.label}</h2>
      <code className="text-[12px] text-muted-foreground">{type.key}</code>
      <span className="text-[12px] text-muted-foreground">{type.storage}</span>
      <span className="ml-auto flex gap-2 text-[12.5px]">
        {custom && (
          <Link href={custom} className="glass-pill rounded-full px-2.5 py-0.5 hover:bg-foreground/[0.06]">
            맞춤 화면
          </Link>
        )}
        {type.key === "card" && (
          <Link href={`${browseHref({ type: "card", filters: [], sort: null, cursor: 0 })}&create=1`} className="glass-pill rounded-full px-2.5 py-0.5 hover:bg-foreground/[0.06]">
            새 카드
          </Link>
        )}
      </span>
    </div>
  )
}

/** 칸 정의 — describe_type 의 칸 그대로(접어 둔다) */
export function FieldDefs({ fields }: { fields: BrowseField[] }) {
  return (
    <details className="glass rounded-2xl px-4 py-2 text-[12.5px]">
      <summary className="cursor-pointer select-none py-1 font-medium">칸 정의 {fields.length}개</summary>
      <div className="overflow-x-auto">
        <table className="mt-2 w-full border-collapse text-left">
          <thead className="text-muted-foreground">
            <tr>
              {["키", "이름", "자료형", "틀", "거르기", "정렬", "필수", "읽기 전용", "가리키는 유형", "선택지", "설명"].map((h) => (
                <th key={h} className="whitespace-nowrap border-b border-[var(--glass-edge)] px-2 py-1 font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f.key} className="align-top">
                <td className="px-2 py-1"><code>{f.key}</code></td>
                <td className="whitespace-nowrap px-2 py-1">{f.label}</td>
                <td className="whitespace-nowrap px-2 py-1">{f.dataTypeLabel}</td>
                <td className="px-2 py-1">{f.frame ?? ""}</td>
                <td className="px-2 py-1">{f.filterable ? "○" : ""}</td>
                <td className="px-2 py-1">{f.sortable ? "○" : ""}</td>
                <td className="px-2 py-1">{f.required ? "○" : ""}</td>
                <td className="px-2 py-1">{f.readOnly ? "○" : ""}</td>
                <td className="px-2 py-1">{f.refTypeKey ?? ""}</td>
                <td className="px-2 py-1">{f.options?.map((o) => o.label).join(" · ") ?? ""}</td>
                <td className="min-w-[240px] px-2 py-1 text-muted-foreground">{f.description ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** 거르기 — 유형 정의의 거를 수 있는 칸만, 자료형마다 연산을 정해 둔다. 주소(GET)로 보낸다 */
export function FilterForm({ fields, q }: { fields: BrowseField[]; q: BrowseQuery }) {
  const filterable = fields.filter((f) => f.filterable)
  if (!filterable.length) return null
  const valueOf = (key: string, op: string) => q.filters.find((x) => x.field === key && x.op === op)?.value ?? ""
  const inputType = (f: BrowseField) => (f.dataType === "date" || f.dataType === "datetime" ? "date" : f.dataType === "number" || f.dataType === "money_krw" ? "number" : "text")
  const cls = "h-8 rounded-lg border border-[var(--glass-edge)] bg-background/60 px-2 text-[12.5px]"
  return (
    <Form action="/omnis" className="glass flex flex-wrap items-end gap-x-3 gap-y-2 rounded-2xl px-4 py-3" aria-label="거르기">
      {q.type && <input type="hidden" name="type" value={q.type} />}
      {q.sort && <input type="hidden" name="sort" value={q.sort} />}
      {filterable.map((f) =>
        filterOpsFor(f).map((op) => (
          <label key={`${f.key}:${op}`} className="flex flex-col gap-0.5 text-[11.5px] text-muted-foreground">
            <span>
              {f.label}
              {OP_LABEL[op] ? ` ${OP_LABEL[op]}` : ""}
            </span>
            {f.options || f.dataType === "bool" ? (
              <select name={`f:${f.key}:${op}`} defaultValue={valueOf(f.key, op)} className={cls}>
                <option value="">전체</option>
                {(f.options ?? [{ key: "true", label: "예" }, { key: "false", label: "아니오" }]).map((o) => (
                  <option key={o.key} value={o.key}>{o.label}</option>
                ))}
              </select>
            ) : (
              <input name={`f:${f.key}:${op}`} type={inputType(f)} defaultValue={valueOf(f.key, op)} className={cn(cls, "w-36")} />
            )}
          </label>
        )),
      )}
      <button type="submit" className="glass-pill h-8 rounded-full px-3 text-[12.5px] hover:bg-foreground/[0.06]">거르기</button>
      {q.filters.length > 0 && (
        <Link href={browseHref(q, { filters: [] })} className="h-8 px-1 text-[12.5px] leading-8 text-muted-foreground hover:text-foreground">
          모두 풀기
        </Link>
      )}
    </Form>
  )
}

function Cell({ v }: { v: CellValue | null | undefined }) {
  if (!v) return <span className="text-muted-foreground/60">—</span>
  if (v.ref) return <Link href={detailHref(v.ref.type, v.ref.id)} className="underline decoration-foreground/20 underline-offset-2 hover:decoration-foreground">{v.text}</Link>
  return <>{v.text}</>
}

/** 목록 — 칸 = 열. 정렬할 수 있는 칸은 머리를 누르면 정렬. 제목 칸은 상세로 */
export function ObjectTable({ type, fields, rows, q, sort, skip, next }: { type: BrowseType; fields: BrowseField[]; rows: BrowseRow[]; q: BrowseQuery; sort: { key: string; dir: "asc" | "desc" } | null; skip: number; next: number | null }) {
  const title = fields.find((f) => f.frame === "title")
  const rest = fields.filter((f) => f !== title)
  const current = sort ? (sort.dir === "desc" ? `-${sort.key}` : sort.key) : null
  const head = (f: BrowseField) => {
    const mark = sort?.key === f.key ? (sort.dir === "desc" ? " ↓" : " ↑") : ""
    return f.sortable ? (
      <Link href={browseHref(q, { sort: sortToggle(current, f.key) })} className="hover:text-foreground">{f.label}{mark}</Link>
    ) : (
      f.label
    )
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="glass overflow-x-auto rounded-2xl" data-testid="object-table">
        <table className="w-full border-collapse text-left text-[12.5px]">
          <thead className="text-muted-foreground">
            <tr>
              {title && <th className="sticky left-0 whitespace-nowrap border-b border-[var(--glass-edge)] bg-background/80 px-3 py-2 font-medium" title={title.description}>{head(title)}</th>}
              {rest.map((f) => (
                <th key={f.key} className="whitespace-nowrap border-b border-[var(--glass-edge)] px-3 py-2 font-medium" title={f.description}>{head(f)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={fields.length} className="px-3 py-6 text-center text-muted-foreground">조건에 맞는 {type.label}이(가) 없습니다.</td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-[var(--glass-edge)] align-top last:border-0" data-row-id={r.id}>
                {title && (
                  <td className="sticky left-0 max-w-[280px] bg-background/80 px-3 py-2 font-medium">
                    <Link href={detailHref(type.key, r.id)} className="hover:underline">{r.title}</Link>
                  </td>
                )}
                {rest.map((f) => (
                  <td key={f.key} className={cn("px-3 py-2", f.dataType === "longtext" ? "min-w-[260px] max-w-[420px]" : "whitespace-nowrap")}>
                    <span className={f.dataType === "longtext" ? "line-clamp-3 whitespace-pre-wrap" : undefined}>
                      <Cell v={r.cells[f.key]} />
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-[12.5px] text-muted-foreground">
        <span>{rows.length ? `${skip + 1}–${skip + rows.length}번째` : ""}</span>
        <span className="flex gap-3">
          {skip > 0 && <Link href={browseHref(q, { cursor: Math.max(0, skip - 50) })} className="hover:text-foreground">이전</Link>}
          {next !== null && <Link href={browseHref(q, { cursor: next })} className="hover:text-foreground">다음</Link>}
        </span>
      </div>
    </div>
  )
}

export function TableSkeleton() {
  return (
    <div className="glass rounded-2xl p-3" aria-busy="true">
      <Skeleton className="h-4 w-full" />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <Skeleton key={i} className="mt-3 h-4 w-full" style={{ opacity: 1 - i * 0.13 }} />
      ))}
    </div>
  )
}

/** 한 건 상세 — 모든 칸(빈 칸도) · 연결 · 값 이력 · 근거 */
export function ObjectDetail({ d }: { d: Extract<BrowseDetailResult, { ok: true }> }) {
  const custom = customScreen(d.type.key, d.row.id)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link href={browseHref({ type: d.type.key, filters: [], sort: null, cursor: 0 })} className="text-[12.5px] text-muted-foreground hover:text-foreground">{d.type.label}</Link>
        <h2 className="text-[18px] font-semibold tracking-[-0.02em]">{d.row.title}</h2>
        <code className="text-[11.5px] text-muted-foreground">{d.row.id}</code>
        {custom && (
          <Link href={custom} className="glass-pill ml-auto rounded-full px-2.5 py-0.5 text-[12.5px] hover:bg-foreground/[0.06]">맞춤 화면</Link>
        )}
      </div>

      <section className="glass divide-y divide-[var(--glass-edge)] overflow-hidden rounded-2xl" aria-label="칸">
        {d.fields.map((f) => (
          <div key={f.key} className="grid grid-cols-[minmax(110px,180px)_1fr] gap-3 px-4 py-2 text-[13px]" data-field={f.key}>
            <div className="text-muted-foreground" title={f.description}>
              {f.label}
              <div className="text-[11px] opacity-70"><code>{f.key}</code> · {f.dataTypeLabel}</div>
            </div>
            <div className="whitespace-pre-wrap break-words">
              {f.frame === "title" ? d.row.title : <Cell v={d.row.cells[f.key]} />}
            </div>
          </div>
        ))}
      </section>

      {d.links.length > 0 && (
        <section className="glass rounded-2xl px-4 py-3 text-[13px]" aria-label="연결">
          <h3 className="mb-1 text-[12.5px] font-medium text-muted-foreground">연결</h3>
          {d.links.map((l) => (
            <div key={l.key} className="grid grid-cols-[minmax(110px,180px)_1fr] gap-3 py-1">
              <span className="text-muted-foreground">{l.label}</span>
              <span>{l.items.length ? l.items.map((x) => x.label).join(", ") : "—"}</span>
            </div>
          ))}
        </section>
      )}

      <section className="glass rounded-2xl px-4 py-3 text-[13px]" aria-label="값 이력">
        <h3 className="mb-1 text-[12.5px] font-medium text-muted-foreground">값 이력{d.history ? ` ${d.history.length}건` : ""}</h3>
        {!d.history || d.history.length === 0 ? (
          <p className="text-muted-foreground">—</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {d.history.map((h, i) => (
              <li key={i} className="grid grid-cols-[130px_70px_1fr] gap-2">
                <span className="text-muted-foreground">{h.at}</span>
                <span className="text-muted-foreground">{h.author}</span>
                <span className="break-words">
                  {h.op === "update" && h.fieldLabel ? `${h.fieldLabel}: ${h.before} → ${h.after}` : h.op === "create" ? "만듦" : h.op === "delete" ? "지움" : h.op}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="glass rounded-2xl px-4 py-3 text-[13px]" aria-label="근거">
        <h3 className="mb-1 text-[12.5px] font-medium text-muted-foreground">근거 {d.evidence.length}건</h3>
        {d.evidence.length === 0 ? (
          <p className="text-muted-foreground">—</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {d.evidence.map((e, i) => (
              <li key={i} className="break-words">
                <span className="text-muted-foreground">{e.capturedAt} · {e.fieldLabel ?? "전체"} · {e.sourceKind}:{e.sourceId}{e.gone ? " · 원천이 지워짐" : ""}</span>
                {e.quote && <div className="mt-0.5 whitespace-pre-wrap">「{e.quote}」</div>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
