/**
 * 흐르는 답의 단어 나누기(순수 함수) — 새로 붙은 단어만 흐리게 나타나게(components/omnis/omnis-ask.tsx · streaming).
 *
 * 글을 공백 덩어리와 단어 덩어리로 번갈아 자른다. 단어마다 span 을 하나씩 두면, 다음 묶음이 와서 다시 그려도
 * 앞 단어의 span 은 같은 자리 같은 key 라 그대로 남고(애니메이션이 다시 돌지 않는다) 새 span 만 처음 그려진다.
 * 이어 붙인 글자가 마지막 단어를 늘리면 그 span 이 그대로 길어진다 — 단어 하나를 두 번 흐리게 하지 않는다.
 */
export function splitWords(text: string): { text: string; word: boolean }[] {
  if (!text) return []
  return text
    .split(/(\s+)/)
    .filter((t) => t.length > 0)
    .map((t) => ({ text: t, word: !/^\s+$/.test(t) }))
}

/**
 * 받은 덩어리를 화면에 몇 번에 나눠 그릴지 — 한 프레임(약 16ms)에 오는 덩어리는 한 번에 그린다.
 * 탭이 가려져 requestAnimationFrame 이 멈춰도 늦어도 maxWaitMs 안에는 그린다
 */
export function createFrameBatcher(flush: () => void, maxWaitMs = 50) {
  let raf = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const run = () => {
    if (raf) cancelAnimationFrame(raf)
    if (timer) clearTimeout(timer)
    raf = 0
    timer = null
    flush()
  }
  return {
    schedule() {
      if (raf || timer) return
      raf = requestAnimationFrame(run)
      timer = setTimeout(run, maxWaitMs)
    },
    /** 남은 것을 지금 그린다 — 흐름이 끝났을 때 */
    now: run,
    cancel() {
      if (raf) cancelAnimationFrame(raf)
      if (timer) clearTimeout(timer)
      raf = 0
      timer = null
    },
  }
}
