// 글마다 처리(C2)의 앞 글 맥락 고르기 — 순수.
// 하루 묶음 분류는 공지와 대답을 한꺼번에 보지만, 글 하나씩 보면 공지는 계획이고 대답은 짧아 사실을 놓친다(재현 보고서 §5:
// 「[재공지] … 포럼」 + 「3회 방문하겠습니다」, 「[안내] 5분 발표 …」 + 「도착해서 8층으로 갑니다」).
// 그래서 같은 업무 스레드 글 · 최근 전사방 공지 · 같은 방 최근 글을 함께 넣는다.
import type { ClassifyMsg } from "../classify/filter"
import { CONTEXT } from "./config"

/** 공지 · 안내 글 — 머리에 [공지] · [안내] · [재공지] · [알림] 이 붙거나 「공지」 「안내드립니다」 로 시작한다 */
const NOTICE = /^\s*(?:[[(【<]\s*(?:재\s*)?(?:공지|안내|알림|필수|중요)[^\])】>]*[\])】>]|(?:재\s*)?공지\s*[:：]|(?:공지|안내)\s*(?:드립니다|합니다|사항))/

export function isNotice(text: string): boolean {
  return NOTICE.test(text.normalize("NFC"))
}

/**
 * 맥락 후보 → 넣을 글. 이번 글 · 그 뒤 글 · 범위 밖 글은 빼고, 같은 글은 한 번만.
 * 우선순위: 같은 업무 스레드 > 전사방 공지 > 같은 방 최근 글(각각 최근 것부터 상한까지), 합쳐서 total 개. 시간 순으로 돌려준다.
 */
export function pickContext(
  target: Pick<ClassifyMsg, "id" | "at">,
  cand: { thread: readonly ClassifyMsg[]; notices: readonly ClassifyMsg[]; room: readonly ClassifyMsg[] },
  limits: { days: number; thread: number; notices: number; room: number; total: number } = CONTEXT
): ClassifyMsg[] {
  const from = target.at.getTime() - limits.days * 86_400_000
  const ok = (m: ClassifyMsg) => m.id !== target.id && m.at.getTime() < target.at.getTime() && m.at.getTime() >= from
  const latest = (xs: readonly ClassifyMsg[]) => [...xs].filter(ok).sort((a, b) => b.at.getTime() - a.at.getTime())
  const out = new Map<string, ClassifyMsg>()
  const add = (xs: readonly ClassifyMsg[], cap: number) => {
    let n = 0
    for (const m of xs) {
      if (out.size >= limits.total || n >= cap) break
      if (out.has(m.id)) continue
      out.set(m.id, m)
      n++
    }
  }
  add(latest(cand.thread), limits.thread)
  add(latest(cand.notices).filter((m) => isNotice(m.content)), limits.notices)
  add(latest(cand.room), limits.room)
  return [...out.values()].sort((a, b) => a.at.getTime() - b.at.getTime())
}
