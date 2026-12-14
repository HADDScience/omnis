"use client"

import { useEffect, useRef, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { useOnboarding } from "./onboarding-provider"
import { TourSurface } from "./tour-surface"
import { useTourClock } from "./use-tour-clock"
import {
  clearTourResume,
  peekTourResume,
  saveTourResume,
  tourStopsFor,
  type TourStop,
} from "./tour-stops"
import { TourSocial } from "./tour-social"
import { DEMO_END, DEMO_LENGTH, TourDemo } from "./tour-demo"
import { useMediaQuery } from "@/hooks/use-media-query"
import { useCurrentUser } from "@/components/layout/current-user"
import "./onboarding.css"

/** 장면 하나를 읽는 시간. 탭 장면은 이 시간이 지나면 다음으로 넘어간다 */
const READ_MS = 7000

type Rect = { x: number; y: number; width: number; height: number }
type Box = {
  /** 비추는 대상(테두리 · 연결선이 붙는다). 없으면 설명창만 가운데 */
  hole: Rect | null
  /** 탭 장면의 화면 본문 — 옅게 비춘다 */
  body: Rect | null
  /** 시연 장면 — 옴니스 방 대화 칸 자리. 대본을 여기에 그린다 */
  demo: Rect | null
  viewportWidth: number
  viewportHeight: number
  cardX: number
  cardY: number
  cardWidth: number
  /** 설명창이 쓸 수 있는 높이 — 보이는 띠(visibleBand) 안. 넘치면 설명창 안에서 스크롤한다 */
  cardMaxHeight: number
  connector: string
}

/** 설명창과 화면 가장자리 사이 여백 */
const EDGE = 16

/**
 * 설명창을 둘 수 있는 세로 띠(안내 화면 좌표). 안내 화면 높이(--app-vh = 100svh)만 믿지 않는다:
 * iOS 메일 앱 같은 인앱 브라우저(Safari 뷰)는 아래 도구막대가 페이지 위에 떠서, 100svh 바닥이
 * 도구막대 밑에 깔리고 설명창 아래쪽(다음 · 이전 단추)이 가려졌다(2026-12-14 시험인턴3).
 * 실제로 보이는 높이(visualViewport)와 안전 영역(env(safe-area-inset-*))을 함께 뺀다.
 */
function visibleBand(
  surface: HTMLElement,
  outer: DOMRect,
  scale: number,
  vh: number
) {
  const vv = window.visualViewport
  const viewTop = vv ? vv.offsetTop : 0
  const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight
  // env() 는 사용자 정의 속성에서 px 로 풀리지 않는다 — padding 에 걸어 둔 탐침에서 읽는다
  const probe = surface.querySelector<HTMLElement>(".spotlight-safe-probe")
  const style = probe ? getComputedStyle(probe) : null
  const safeTop = style ? parseFloat(style.paddingTop) || 0 : 0
  const safeBottom = style ? parseFloat(style.paddingBottom) || 0 : 0
  const top = Math.max(0, (viewTop - outer.top) / scale) + safeTop + EDGE
  const bottom =
    Math.min(vh, (viewBottom - outer.top) / scale) - safeBottom - EDGE
  // 아주 낮은 창에서도 설명창이 뒤집히지 않게 최소 높이는 남긴다
  return { top, bottom: Math.max(bottom, top + 120) }
}

/** 화면에 실제로 보이는 첫 요소 — PC 상단 nav 와 폰 하단 nav 가 같은 표식을 달고 있어 보이는 쪽을 고른다 */
function visibleNode(selector: string) {
  return [...document.querySelectorAll<HTMLElement>(selector)].find((item) => {
    const rect = item.getBoundingClientRect()
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > 0 &&
      rect.left < window.innerWidth &&
      rect.bottom > 0 &&
      rect.top < window.innerHeight
    )
  })
}

/** 요소를 감싼 스크롤 칸 · 화면과 겹치는 부분만 — 잘려 안 보이는 곳까지 비추지 않는다 */
function clippedRect(node: HTMLElement) {
  const rect = node.getBoundingClientRect()
  let left = Math.max(0, rect.left)
  let top = Math.max(0, rect.top)
  let right = Math.min(window.innerWidth, rect.right)
  let bottom = Math.min(window.innerHeight, rect.bottom)
  for (
    let parent = node.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent)
    const bounds = parent.getBoundingClientRect()
    if (/auto|scroll|hidden|clip/.test(style.overflowX)) {
      left = Math.max(left, bounds.left)
      right = Math.min(right, bounds.right)
    }
    if (/auto|scroll|hidden|clip/.test(style.overflowY)) {
      top = Math.max(top, bounds.top)
      bottom = Math.min(bottom, bounds.bottom)
    }
  }
  return right <= left || bottom <= top ? null : { left, top, right, bottom }
}

function Stop({
  stops,
  index,
  from,
  onAdvance,
  onFinish,
  onPrevious,
}: {
  stops: readonly TourStop[]
  index: number
  /** 안내를 시작한 화면 — 소셜 연결로 나갔다 돌아온 뒤에도 끝나면 이리로 */
  from: string
  onAdvance: () => void
  onFinish: () => void
  onPrevious: () => void
}) {
  const stop = stops[index]
  const router = useRouter()
  const pathname = usePathname()
  const { setSpotlightTarget } = useOnboarding()
  const card = useRef<HTMLElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [settled, setSettled] = useState(false)
  // 4초 안에 그 화면에 못 가면(느린 망 · 화면 오류) 기다리지 않는다 — 시연은 화면 가운데에서라도 대본을 돌린다
  const [late, setLate] = useState(false)
  const lateRef = useRef(false)
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)")
  const phone = useMediaQuery("(max-width: 767px)")
  const copy = phone && stop.phoneCopy ? stop.phoneCopy : stop.copy
  // 간편 로그인은 고르는 장면이라 저절로 넘기지 않는다(시계 0 = 멈춤). 시연은 대본 길이만큼
  const duration = stop.social
    ? 0
    : stop.demo
      ? DEMO_LENGTH[stop.demo]
      : // 긴 설명(새로 생긴 것을 모은 장면)은 읽을 시간을 더 준다
        Math.max(READ_MS, copy.length * 55)
  // 시계는 그 화면에 도착한 뒤부터 — 옮겨 가는 동안(첫 접속은 화면을 받는 데 몇 초 걸린다) 읽을 시간이 깎이지 않게.
  // 시연은 자리를 잰 뒤부터 — 대본이 앞서 흘러가지 않게
  const arrived = !stop.route || pathname === stop.route || late
  const ready = arrived && (!stop.demo || !!box?.demo)
  const clock = useTourClock(duration, onAdvance, settled && ready)
  // 장면의 화면으로 옮겨 간다. 이미 그 화면이면 그대로 둔다(다시 읽으면 쓰던 글 · 스크롤이 사라진다)
  useEffect(() => {
    if (stop.route && pathname !== stop.route) router.push(stop.route)
    // 들어갈 때 한 번만 — 옮겨 간 뒤 pathname 이 바뀌어도 다시 밀지 않는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop])
  useEffect(() => {
    setSpotlightTarget(stop.target ?? null)
    const timeout = window.setTimeout(() => setSettled(true), 1000)
    const lateTimeout = window.setTimeout(() => {
      lateRef.current = true
      setLate(true)
    }, 4000)
    const measure = () => {
      const surface = document.querySelector<HTMLElement>(".spotlight-surface")
      if (!surface) return
      const outer = surface.getBoundingClientRect()
      const scale = outer.width / surface.clientWidth || 1
      const vw = surface.clientWidth
      const vh = surface.clientHeight
      const local = (r: { left: number; top: number; right: number; bottom: number }, pad = 0): Rect => {
        const x = Math.max(4, (r.left - outer.left) / scale - pad)
        const y = Math.max(4, (r.top - outer.top) / scale - pad)
        return {
          x,
          y,
          width: Math.min((r.right - outer.left) / scale + pad, vw - 4) - x,
          height: Math.min((r.bottom - outer.top) / scale + pad, vh - 4) - y,
        }
      }
      const node = stop.target ? visibleNode(`[data-onboarding="${stop.target}"]`) : undefined
      const clip = node ? clippedRect(node) : null
      // 시연은 대화 칸을 테두리 여백 없이 꼭 맞게 덮는다 — 진짜 입력칸이 틈으로 보이지 않게
      let hole = clip ? local(clip, stop.demo ? 0 : 5) : null
      // 화면 본문 — 떠 있는 nav 밑으로 비워 둔 여백(padding)은 빼고 잰다
      let body: Rect | null = null
      const main = stop.body ? visibleNode("[data-main-scroll]") : undefined
      const mainClip = main ? clippedRect(main) : null
      if (main && mainClip) {
        const style = getComputedStyle(main)
        body = local({
          ...mainClip,
          top: mainClip.top + parseFloat(style.paddingTop || "0"),
          bottom: mainClip.bottom - parseFloat(style.paddingBottom || "0"),
        })
        if (body.width <= 0 || body.height <= 0) body = null
      }
      let cw = Math.min(330, vw - 32)
      const band = visibleBand(surface, outer, scale, vh)
      const cardMaxHeight = band.bottom - band.top
      const ch = Math.min(card.current?.offsetHeight ?? 300, cardMaxHeight)
      const clampX = (value: number) =>
        Math.max(16, Math.min(value, vw - cw - 16))
      const clampY = (value: number) =>
        Math.max(band.top, Math.min(value, band.bottom - ch))
      const gap = 20
      let cardX = 16
      let cardY = 16
      let connector = ""
      let demo: Rect | null = null
      if (stop.demo) {
        const room =
          hole ??
          (lateRef.current
            ? { x: 16, y: 16, width: vw - 32, height: vh - 32 }
            : null)
        if (!room) {
          setBox((previous) =>
            previous ? { ...previous, hole: null, demo: null } : null
          )
          return
        }
        if (room.x - 32 >= 260) {
          // PC — 대화 목록 자리에 설명창, 대화 칸 전체가 시연
          cw = Math.min(330, room.x - 32)
          cardX = (room.x - cw) / 2
          cardY = clampY(room.y + room.height / 2 - ch / 2)
          demo = room
        } else {
          // 폰 · 좁은 창 — 설명창을 아래에 붙이고 그 위까지가 시연. 진짜 입력칸은 설명창과 그늘 밑에 깔린다
          cw = Math.min(420, vw - 32)
          cardX = clampX(room.x + room.width / 2 - cw / 2)
          cardY = Math.max(band.top, band.bottom - ch)
          demo = {
            ...room,
            height: Math.max(120, Math.min(room.height, cardY - 12 - room.y)),
          }
        }
        hole = demo
      } else if (stop.target && !hole) {
        // 대상을 아직 못 찾았다(화면을 옮겨 가는 중이거나 접혀 있다) — 지난 자리에 둔다
        setBox((previous) => (previous ? { ...previous, hole: null, body } : null))
        return
      }
      if (demo) {
        // 위에서 자리를 정했다
      } else if (!hole) {
        cardX = (vw - cw) / 2
        cardY = clampY((vh - ch) / 2)
      } else {
        const { x, y, width, height } = hole
        if (x + width + gap + cw <= vw - 16 || x - gap - cw >= 16) {
          const toRight = x + width + gap + cw <= vw - 16
          cardX = toRight ? x + width + gap : x - gap - cw
          cardY = clampY(y + height / 2 - ch / 2)
          const anchorY = Math.max(
            cardY + 20,
            Math.min(y + height / 2, cardY + ch - 20)
          )
          const fromX = toRight ? x + width : x
          const toX = toRight ? cardX : cardX + cw
          connector = `M ${fromX} ${y + height / 2} C ${(fromX + toX) / 2} ${y + height / 2}, ${(fromX + toX) / 2} ${anchorY}, ${toX} ${anchorY}`
        } else {
          cardX = clampX(x + width / 2 - cw / 2)
          const belowFits = y + height + gap + ch <= band.bottom
          const aboveFits = y - gap - ch >= band.top
          const below =
            belowFits ||
            (!aboveFits && y + height / 2 < (band.top + band.bottom) / 2)
          cardY = clampY(below ? y + height + gap : y - gap - ch)
          if (belowFits || aboveFits) {
            const anchorX = Math.max(
              cardX + 20,
              Math.min(x + width / 2, cardX + cw - 20)
            )
            const fromY = below ? y + height : y
            const toY = below ? cardY : cardY + ch
            connector = `M ${x + width / 2} ${fromY} C ${x + width / 2} ${(fromY + toY) / 2}, ${anchorX} ${(fromY + toY) / 2}, ${anchorX} ${toY}`
          }
        }
      }
      const next: Box = {
        hole,
        body,
        demo,
        viewportWidth: vw,
        viewportHeight: vh,
        cardX,
        cardY,
        cardWidth: cw,
        cardMaxHeight,
        connector,
      }
      setBox((previous) =>
        previous && JSON.stringify(previous) === JSON.stringify(next)
          ? previous
          : next
      )
    }
    // Follow menu transitions and scrolling in the same frame, without a 100ms trailing hole.
    let frame = 0
    const track = () => {
      measure()
      frame = requestAnimationFrame(track)
    }
    frame = requestAnimationFrame(track)
    return () => {
      clearTimeout(timeout)
      clearTimeout(lateTimeout)
      cancelAnimationFrame(frame)
    }
  }, [stop, setSpotlightTarget])
  const cardStyle = box
    ? {
        left: box.cardX,
        top: box.cardY,
        width: box.cardWidth,
        maxHeight: box.cardMaxHeight,
      }
    : undefined
  const last = index === stops.length - 1
  return (
    <>
      <i className="spotlight-safe-probe" aria-hidden="true" />
      <svg
        className="spotlight-shade"
        width="100%"
        height="100%"
        aria-hidden="true"
      >
        <defs>
          <mask id="omnis-spotlight-hole">
            <rect width="100%" height="100%" fill="white" />
            {/* 본문은 옅게 — 무엇이 있는지 보이되 비추는 탭보다 앞에 나서지 않는다 */}
            {box?.body && (
              <rect
                data-spotlight-body
                x={box.body.x}
                y={box.body.y}
                width={box.body.width}
                height={box.body.height}
                rx="14"
                fill="black"
                fillOpacity=".6"
              />
            )}
            {box?.hole && (
              <rect
                x={box.hole.x}
                y={box.hole.y}
                width={box.hole.width}
                height={box.hole.height}
                rx="10"
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          width="100%"
          height="100%"
          fill="black"
          fillOpacity=".56"
          mask="url(#omnis-spotlight-hole)"
        />
        {box?.hole && (
          <rect
            x={box.hole.x}
            y={box.hole.y}
            width={box.hole.width}
            height={box.hole.height}
            rx="10"
            fill="none"
            stroke="var(--primary)"
            strokeWidth="2"
          />
        )}
        {box?.hole && box.connector && (
          <path
            d={box.connector}
            fill="none"
            stroke="var(--primary)"
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity=".85"
          />
        )}
      </svg>
      {stop.demo && box?.demo && (
        <TourDemo
          script={stop.demo}
          // 모션 감소 — 타이핑 · 스트리밍 없이 끝 장면을 바로
          elapsed={reduced ? DEMO_END[stop.demo] : clock.elapsed}
          rect={box.demo}
        />
      )}
      <section
        ref={card}
        className="spotlight-card"
        style={cardStyle}
        data-tour-stop={stop.id}
      >
        {/* 읽을 거리만 스크롤한다 — 보이는 높이가 모자라도 진행 막대 · 이전 · 다음 단추는 늘 보인다 */}
        <div className="spotlight-card-body" data-spotlight-card-body>
          <span className="intro-eyebrow">
            OMNIS GUIDE · {index + 1} / {stops.length}
          </span>
          <h2>{stop.title}</h2>
          <p>{copy}</p>
          {stop.social && (
            <TourSocial
              onLeave={() => saveTourResume({ stop: index + 1, from })}
            />
          )}
          {stop.target && !box?.hole && settled && (
            <p className="spotlight-fallback">
              현재 화면에서는 이 영역이 접혀 있거나 표시되지 않아요. 메뉴를 열어
              확인할 수 있어요.
            </p>
          )}
        </div>
        <div className="spotlight-card-foot">
          {duration > 0 && (
            <>
              <div className="intro-progress">
                <span>
                  <i
                    style={{ transform: `scaleX(${clock.elapsed / duration})` }}
                  />
                </span>
              </div>
              <div className="spotlight-playback">
                <button onClick={clock.toggle}>
                  {clock.paused ? "▷ 재생" : "Ⅱ 일시정지"}
                </button>
                <span>
                  {clock.paused
                    ? "일시정지 중"
                    : `자동 진행 · ${Math.max(1, Math.ceil((duration - clock.elapsed) / 1000))}초`}
                </span>
              </div>
            </>
          )}
          <div className="spotlight-controls">
            <button
              disabled={index === 0}
              onClick={onPrevious}
              aria-label="이전 안내"
            >
              ← 이전
            </button>
            <button onClick={onFinish}>안내 건너뛰기</button>
            <button className="spotlight-next" onClick={onAdvance}>
              {last ? "안내 마치기" : stop.social ? "나중에" : "다음 →"}
            </button>
          </div>
        </div>
        <span role="status" className="sr-only">
          {stop.title}
        </span>
      </section>
    </>
  )
}

export default function SpotlightTour({ onFinish, survey = false }: { onFinish: () => void; survey?: boolean }) {
  const { intern } = useCurrentUser()
  const [stops] = useState(() => tourStopsFor({ survey, intern }))
  const router = useRouter()
  const pathname = usePathname()
  // 소셜 연결에서 돌아왔으면 적어 둔 장면부터(이 컴포넌트는 브라우저에서만 그린다 — ssr: false)
  const [resume] = useState(peekTourResume)
  useEffect(() => clearTourResume(), [])
  const [index, setIndex] = useState(Math.min(resume?.stop ?? 0, stops.length - 1))
  const { setSpotlightTarget } = useOnboarding()
  // 안내는 장면마다 화면을 옮겨 다닌다. 끝나면 안내를 시작한 화면으로 돌려보낸다
  const [from] = useState(resume?.from ?? pathname)
  const latest = useRef(pathname)
  useEffect(() => {
    latest.current = pathname
  }, [pathname])
  useEffect(() => () => setSpotlightTarget(null), [setSpotlightTarget])
  const finish = () => {
    onFinish()
    if (latest.current !== from) router.push(from)
  }
  return (
    <TourSurface
      label="Omnis 화면 안내"
      onEscape={finish}
      className="spotlight-surface"
    >
      <Stop
        key={index}
        stops={stops}
        index={index}
        from={from}
        onAdvance={() =>
          index === stops.length - 1 ? finish() : setIndex(index + 1)
        }
        onFinish={finish}
        onPrevious={() => setIndex(Math.max(0, index - 1))}
      />
    </TourSurface>
  )
}
