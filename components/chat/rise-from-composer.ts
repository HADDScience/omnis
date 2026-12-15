import { animate } from "motion/react"

/**
 * 보낸 내 말풍선이 입력창의 글 자리에서 떠올라 제자리로 간다(Telegram · iMessage 방식) — 세 방(전사 · 업무 · 옴니스)이 같이 쓴다.
 *
 * 위치와 크기(0.94 → 1)만 스프링으로 움직이고 폭 · 높이는 건드리지 않는다 — 글자가 다시 줄바꿈되지 않는다.
 * 목록이 맨 아래로 따라가는 스크롤이 먼저 끝나야 자리를 잴 수 있어서, 붙는 순간에는 숨겨 두고 다음 프레임에 잰다.
 * 움직임 줄이기에서는 150ms 페이드만. 입력창을 못 찾거나 너무 멀면(위로 올려 읽는 중) 페이드만 한다.
 */
const seen = new WeakSet<Element>()

/** 입력창 스프링 — SPRING(450/30)과 같은 값. 약 0.27s, 되튐 거의 없음 */
const RISE = { type: "spring", stiffness: 450, damping: 30 } as const

export function riseFromComposer(el: HTMLElement | null) {
  if (!el || seen.has(el)) return
  seen.add(el)
  el.style.opacity = "0"
  requestAnimationFrame(() => {
    if (!el.isConnected) return
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const rect = el.getBoundingClientRect()
    const pill = nearestComposerBelow(rect)
    const dy = pill ? pill.top + 8 - rect.top : 0
    el.style.opacity = ""
    if (reduce || !pill || dy <= 0 || dy > 480) {
      animate(el, { opacity: [0, 1] }, { duration: 0.15 })
      return
    }
    el.style.transformOrigin = "bottom right"
    animate(el, { y: [dy, 0], scale: [0.94, 1], opacity: [0.5, 1] }, { ...RISE, opacity: { duration: 0.12 } })
  })
}

/** 이 말풍선 아래, 가로로 겹치는 입력창 중 가장 가까운 것 — 패널과 메신저가 같이 열려 있어도 제 방의 입력창을 고른다 */
function nearestComposerBelow(rect: DOMRect): DOMRect | null {
  let best: DOMRect | null = null
  for (const p of document.querySelectorAll<HTMLElement>("[data-composer-pill]")) {
    const r = p.getBoundingClientRect()
    if (r.width === 0 || r.top < rect.top) continue
    if (r.right < rect.left || r.left > rect.right) continue
    if (!best || r.top < best.top) best = r
  }
  return best
}
