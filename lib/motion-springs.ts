// 말랑한 움직임(Motion 스프링) 값 — 한 곳. 값을 바꿔 가며 느낌을 맞춘다.
// 쓰는 곳: 아래 탭 막대(홈 · 아카이브, components/layout/floating-nav.tsx · archive-tab-bar.tsx),
//          바텀 시트(아카이브 고르기 · 옴니스 정보 시트), 옴니스 명령 팝업.
// 움직임 줄이기(prefers-reduced-motion)에서는 MotionConfig reducedMotion="user" 로 위치 · 크기 움직임을 끈다.
//
// 스프링 읽는 법: 감쇠비 ζ = damping / (2·√(stiffness·mass)).
//   stiffness 450 · damping 30 · mass 1 → ζ ≈ 0.71 → 오버슈트 약 4% · 0.27초 안팎에 멈춘다.
//   더 출렁이게: damping 을 줄인다(26 → 약 7%). 더 빠르게: stiffness 를 올린다.

/** 막대 변신 · ← 캡슐 등장 · 칸 폭 · 알약 이동 */
export const SPRING = { type: "spring", stiffness: 450, damping: 30, mass: 1 } as const

/** 바텀 시트 안의 줄 · 명령 팝업 — 조금 더 가볍게 */
export const SPRING_SOFT = { type: "spring", stiffness: 500, damping: 32, mass: 0.9 } as const

/** 눌렀을 때 줄어드는 비율 — 떼면 SPRING 으로 돌아온다 */
export const PRESS_SCALE = 0.96

/** 막대 안 글자 · 아이콘이 바뀔 때 흐려지는 정도(px) */
export const SWAP_BLUR = 3

/** 글자 · 아이콘 바뀜 — 흐림 + 투명도 */
export const SWAP = {
  initial: { opacity: 0, filter: `blur(${SWAP_BLUR}px)` },
  animate: { opacity: 1, filter: "blur(0px)" },
  exit: { opacity: 0, filter: `blur(${SWAP_BLUR}px)` },
  transition: { duration: 0.18 },
} as const

/** 시트 · 팝업이 떠오를 때(아래에서 살짝 · 작게 → 제자리) */
export const POP = {
  initial: { opacity: 0, y: 10, scale: 0.97, filter: `blur(${SWAP_BLUR}px)` },
  animate: { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" },
  exit: { opacity: 0, y: 6, scale: 0.98, filter: `blur(${SWAP_BLUR}px)` },
} as const

/** vaul 바텀 시트 열기 · 닫기의 곡선 — vaul 은 CSS 전환이라 스프링 대신 살짝 넘치는 곡선(약 4%)으로 맞춘다 */
export const SHEET_EASE = "cubic-bezier(0.32, 1.28, 0.6, 1)"
export const SHEET_DURATION_S = 0.34

/** 바텀 시트(vaul DrawerContent)의 style — 움직임 줄이기에서는 주지 않는다(useReducedMotion) */
export const SHEET_STYLE = { animationDuration: `${SHEET_DURATION_S}s`, animationTimingFunction: SHEET_EASE } as const

/** 채팅 전환 길이(초) — app/globals.css 의 --dur-fast · --dur-base · --dur-slow 와 같은 값. CSS 전환과 Motion 이 같은 박자로 움직이게 */
export const DUR_FAST_S = 0.15
export const DUR_BASE_S = 0.25
export const DUR_SLOW_S = 0.7
/** 감속 곡선 — globals.css 의 --ease-chat(ease-chat) 과 같은 값 */
export const EASE_OUT = [0.22, 1, 0.36, 1] as const
