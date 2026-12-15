// 밀린 글 처리 — 순수 규칙(prisma 없음). 서버 쪽은 ./backlog.ts. 시험: ./backlog-rules.test.ts
// 2026-12-15 정우창: 카톡 이식은 대화를 옴니스 채팅에 그대로 넣는 일일 뿐 — 이식 글도 전사방 글로 같은 글마다 처리를 탄다.
// 라우트를 거치지 않고 한꺼번에 들어오므로, 앱 쪽 크론이 처리 기록이 없는 글을 시간 순서대로 하나씩 넣는다.
import type { RunResult } from "../classify/pipeline"

/** 카톡 이식 글인가 — 이식은 sourceId 를 kakao:<sha1> 로 남긴다(prisma/schema.prisma ChatMessage.sourceId). 통계용 꼬리표로만 쓴다 */
export function isKakaoImport(sourceId: string | null | undefined): boolean {
  return typeof sourceId === "string" && sourceId.startsWith("kakao:")
}

/** 처리를 시작한 날 — 이 앞의 글은 보지 않는다(메우기 승인 범위가 12/15 부터) */
export const BACKLOG_START = new Date("2026-12-15T00:00:00+09:00")
/** 이식이 늦게 들어와도 받는 기간 */
export const BACKLOG_WINDOW_MS = 3 * 86_400_000

/** 볼 글의 시작 시각 — 3일 전과 시작한 날 중 늦은 쪽 */
export function backlogSince(now: Date): Date {
  return new Date(Math.max(BACKLOG_START.getTime(), now.getTime() - BACKLOG_WINDOW_MS))
}

/** 건너뛴 글 기억 — 실행 기록 없이 끝난 글(짧은 글 · 원천 밖 …)을 다음 차례에 다시 보지 않게. 기간 밖은 버린다 */
export type BacklogSkipped = Record<string, { why: string; at: string }>

export function pruneSkipped(skipped: BacklogSkipped, since: Date): BacklogSkipped {
  return Object.fromEntries(Object.entries(skipped).filter(([, v]) => new Date(v.at).getTime() >= since.getTime()))
}

/** 처리할 글 — 실행 기록도 건너뛴 기억도 없는 것을 글 시각 순서대로(앞 글이 맥락이 되게) */
export function backlogPick<T extends { id: string; createdAt: Date }>(rows: readonly T[], o: { done: ReadonlySet<string>; skipped: BacklogSkipped }): T[] {
  return rows.filter((r) => !o.done.has(r.id) && !o.skipped[r.id]).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
}

/** 다시 볼 까닭 — 잠깐 막힌 것(상한 · 예산 · 잠금 · 꺼짐)은 기억하지 않고 다음 차례에 다시 본다 */
export function retryLater(why: string): boolean {
  return /상한|예산|off|이미 처리함/.test(why)
}

/**
 * 비교 칸 — 이식이 붙인 업무 카드(taskId)와 수집 흐름의 판정을 나란히. id · 건수 · 판정만(글 · 제목 · 인용 없음).
 * 수집 흐름은 지금 연혁(record)만 고른다 — 업무를 고르는 단계가 없어 collectTaskId 는 늘 null 이다.
 * 대신 이식의 업무 이름이 모델 입력(글의 task)으로 들어갔는지(taskGiven)와, 수집이 고른 유형 · 관계 대상을 남긴다
 */
export function importCompare(importTaskId: string | null, res: Pick<RunResult, "pickCandidates" | "outcomes" | "samples" | "links" | "updates">) {
  const targets = [
    ...(res.links ?? []).map((l) => ({ kind: l.target.kind, id: l.target.id, rel: "link" as const })),
    ...(res.updates ?? []).map((u) => ({ kind: "record" as const, id: u.objectId, rel: "update" as const })),
  ]
  return {
    importTaskId,
    taskGiven: importTaskId !== null,
    collectTaskId: null,
    candidates: res.pickCandidates,
    outcomes: res.outcomes,
    types: [...new Set(res.samples.map((s) => s.typeKey))],
    targets,
  }
}
