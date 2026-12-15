// 옴니스 코어 글마다 처리(C2) 설정 — 순수(prisma 없음).
// 설계: 옴니스 코어 수집 설계 2판(2026-12-04) C-1 · C-6 의 C2 행. 실제 14일 재현 보고서(2026-12-04) §5.

export type CollectMode = "off" | "dry" | "on"

/** off(기본): 아무것도 하지 않는다 · dry: 제안을 만들지 않고 실행 기록만 · on: 새벽 분류처럼 새 제안을 만든다 */
/** 값은 flag("OMNIS_COLLECT") · flagEnv() 로 읽어 넘긴다 — process.env 를 직접 보지 않는다(lib/flags.ts 머리 「값을 두는 곳」) */
export function collectMode(v: string | undefined): CollectMode {
  const s = (v ?? "").trim().toLowerCase()
  return s === "dry" || s === "on" ? s : "off"
}

/**
 * 「#업무 글 → 카드 재구성」(runTaskRebuild)을 쉬는가 — 글마다 처리가 on 이고 스위치가 off 일 때만.
 * dry · off 동안에는 수집이 아무것도 반영하지 않으므로 재구성을 끄면 업무 카드가 멈춘다 — 그래서 늘 돈다
 */
export function rebuildPaused(collect: string | undefined, rebuildSwitch: string | undefined): boolean {
  return collectMode(collect) === "on" && (rebuildSwitch ?? "").trim().toLowerCase() === "off"
}

/** 글 쓰기 라우트는 60초 안에 끝나야 한다 — 40초를 넘기면 그 글을 「안 본 글」로 남겨 새벽 분류가 받는다 */
export const COLLECT_LIMIT_MS = 40_000

/** 사실 뽑기에 함께 넣는 앞 글 — 「공지 한 글 + 짧은 대답」 으로 나뉜 사실을 이어 읽게(재현 보고서 §5) */
export const CONTEXT = {
  /** 이만큼 앞의 글까지 */
  days: 2,
  /** 같은 업무 스레드 글 */
  thread: 5,
  /** 전사방 공지 · 안내 */
  notices: 3,
  /** 같은 방의 최근 글 */
  room: 5,
  /** 합쳐서 */
  total: 10,
} as const
