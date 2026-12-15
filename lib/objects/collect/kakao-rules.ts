// 글마다 처리의 카톡 원천 — 순수 규칙(prisma 없음). 서버 쪽은 ./kakao.ts. 시험: ./kakao-rules.test.ts
// 2026-12-15 정우창: 카톡 이식으로 들어온 글도 글마다 처리를 dry 로 거친다 — 이식 구조화(업무 카드 연결)와 나란히 보려고.
import type { RunResult } from "../classify/pipeline"

export type KakaoMode = "off" | "dry"

/** OMNIS_COLLECT_KAKAO — dry 만 켜짐. on 은 없다(반영은 이식 구조화와 겹쳐 정우창이 나중에 정한다) */
export function kakaoMode(raw: string | undefined): KakaoMode {
  return (raw ?? "").trim().toLowerCase() === "dry" ? "dry" : "off"
}

/** 카톡 이식 글인가 — 이식은 sourceId 를 kakao:<sha1> 로 남긴다(prisma/schema.prisma ChatMessage.sourceId) */
export function isKakaoImport(sourceId: string | null | undefined): boolean {
  return typeof sourceId === "string" && sourceId.startsWith("kakao:")
}

/** 처리를 시작한 날(이 앞의 이식 글은 보지 않는다 — 메우기 승인 범위가 12/15 부터) */
export const KAKAO_START = new Date("2026-12-15T00:00:00+09:00")
/** 이식이 늦게 들어와도 받는 기간 */
export const KAKAO_WINDOW_MS = 3 * 86_400_000

/** 볼 글의 시작 시각 — 3일 전과 시작한 날 중 늦은 쪽 */
export function kakaoSince(now: Date): Date {
  return new Date(Math.max(KAKAO_START.getTime(), now.getTime() - KAKAO_WINDOW_MS))
}

/** 건너뛴 글 기억 — 실행 기록 없이 끝난 글(짧은 글 · 원천 밖 …)을 다음 차례에 다시 보지 않게. 기간 밖은 버린다 */
export type KakaoSkipped = Record<string, { why: string; at: string }>

export function pruneSkipped(skipped: KakaoSkipped, since: Date): KakaoSkipped {
  return Object.fromEntries(Object.entries(skipped).filter(([, v]) => new Date(v.at).getTime() >= since.getTime()))
}

/** 처리할 글 — 실행 기록도 건너뛴 기억도 없는 것을 글 시각 순서대로(앞 글이 맥락이 되게) */
export function kakaoPick<T extends { id: string; createdAt: Date }>(rows: readonly T[], o: { done: ReadonlySet<string>; skipped: KakaoSkipped }): T[] {
  return rows.filter((r) => !o.done.has(r.id) && !o.skipped[r.id]).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
}

/** 다시 볼 까닭 — 잠깐 막힌 것(상한 · 예산 · 시간)은 기억하지 않고 다음 차례에 다시 본다 */
export function retryLater(why: string): boolean {
  return /상한|예산|off|이미 처리함/.test(why)
}

/**
 * 비교 칸 — 이식이 붙인 업무 카드(taskId)와 수집 흐름의 판정을 나란히. id · 건수 · 판정만(글 · 제목 · 인용 없음).
 * 수집 흐름은 지금 연혁(record)만 고른다 — 업무를 고르는 단계가 없어 collectTaskId 는 늘 null 이다.
 * 대신 이식의 업무 이름이 모델 입력(글의 task)으로 들어갔는지(taskGiven)와, 수집이 고른 유형 · 관계 대상을 남긴다
 */
export function kakaoCompare(importTaskId: string | null, res: Pick<RunResult, "pickCandidates" | "outcomes" | "samples" | "links" | "updates">) {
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
