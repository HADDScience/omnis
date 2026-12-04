// 분류 원천 밖 글 수(C0) — 분류는 전사방 글만 읽는다(source.ts). 같은 시간에 다른 방에 쓰인 글을 방 종류별로 세어
// 실행 기록에 남긴다. 분류가 0건으로 끝났을 때 「글이 없었다」와 「원천 밖에만 있었다」를 기록만 보고 가르려는 것이다.
// 세기만 한다 — 분류 대상 · 결과는 바뀌지 않는다.

/** 방 종류 → 글 수. 0 인 종류는 넣지 않는다 */
export type OutsideCounts = Record<string, number>

export interface OutsideSummary {
  /** 분류가 읽은 범위(since ~ until) 안에서 원천 밖에 쓰인 글 */
  window: OutsideCounts
  /** 그중 지난 분류 실행의 끝(prevUntil) 뒤에 쓰인 글 — 지난 실행이 없으면 window 와 같다 */
  fresh: OutsideCounts
  /** 지난 분류 실행이 읽은 범위의 끝(ISO). 없으면 null */
  prevUntil: string | null
}

/** 사람이 읽는 방 종류 이름 — lib/chat-feed.ts ROOM_KIND_LABEL 과 같다(그 파일은 DB 를 불러 여기서는 따로 둔다) */
const LABEL: Record<string, string> = { COMPANY: "전사방", OMNIS_DM: "옴니스 1:1", GROUP: "단톡방", DM: "1:1", TASK: "업무방" }

/** 방마다 센 줄 → 방 종류별 합. 많은 순 */
export function countByKind(rows: readonly { kind: string; n: number }[]): OutsideCounts {
  const sum = new Map<string, number>()
  for (const r of rows) if (r.n > 0) sum.set(r.kind, (sum.get(r.kind) ?? 0) + r.n)
  return Object.fromEntries([...sum].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
}

export const totalOf = (c: OutsideCounts) => Object.values(c).reduce((a, b) => a + b, 0)

/** 지난 실행 기록들의 until 중 가장 늦은 것 */
export function lastUntil(metas: readonly unknown[]): Date | null {
  let best: number | null = null
  for (const m of metas) {
    const u = (m as { until?: unknown } | null)?.until
    const t = typeof u === "string" ? Date.parse(u) : NaN
    if (!Number.isNaN(t) && (best === null || t > best)) best = t
  }
  return best === null ? null : new Date(best)
}

/** 제목 줄에 붙일 한 마디 — 지난 실행 뒤 원천 밖 새 글. 없으면 「원천 밖 새 글 0」 */
export function outsideTitle(s: OutsideSummary): string {
  const n = totalOf(s.fresh)
  if (!n) return " · 원천 밖 새 글 0"
  const parts = Object.entries(s.fresh).map(([k, v]) => `${LABEL[k] ?? k} ${v}`)
  return ` · 원천 밖 새 글 ${n}(${parts.join(" · ")})`
}
