// 글마다 처리 0건 감시 — 순수 규칙. 서버 쪽은 ./watch.ts. 시험: ./backlog-rules.test.ts
/** 원천 — 카톡 이식 글은 채팅이다(통계 꼬리표 imported 로만 나눈다, 2026-12-15 정우창) */
export type CollectSource = "chat" | "mail"
export const SOURCE_NAME: Record<CollectSource, string> = { chat: "채팅", mail: "메일" }

/** 실행 기록 id → 원천. 글마다 처리의 실행 기록이 아니면 null */
export function sourceOfRunId(id: string): CollectSource | null {
  if (!id.startsWith("collect-")) return null
  if (id.startsWith("collect-mail-")) return "mail"
  return "chat"
}

/**
 * 알릴 원천 — 켜져 있는(active) 원천 중 하루 기록이 0건인 것 가운데, 지난 감시 때는 0건이 아니었던 것만(같은 0건을 날마다 알리지 않는다).
 * 0건이 이어지면 한 번만, 기록이 생겼다가 다시 0건이 되면 다시 알린다
 */
export function watchAlert(counts: Partial<Record<CollectSource, number>>, active: readonly CollectSource[], prevZero: readonly CollectSource[]): { zero: CollectSource[]; alert: CollectSource[] } {
  const zero = active.filter((s) => !(counts[s] ?? 0))
  return { zero, alert: zero.filter((s) => !prevZero.includes(s)) }
}
