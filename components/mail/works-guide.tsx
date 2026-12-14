"use client"

/**
 * 웍스 안내 페이지(/works-guide) — iOS 홈 화면 앱은 PiP 를 못 띄우므로, 홈 화면 앱이 Safari 앱으로 이 페이지를 연다.
 * 여기서 단추 한 번에 단계 영상을 PiP 로 띄우고(같은 클릭 안에서 동기로) 웍스 앱 비밀번호 화면을 새 탭으로 연다.
 * 로그인 없이 열린다 — 개인정보 · 토큰을 담지 않는다. ?debug=1 이면 PiP 사건 기록을 보여 준다.
 */
import { useEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { LinkSquare02Icon } from "@hugeicons/core-free-icons"
import { buttonVariants } from "@/components/ui/button"
import { apiUrl } from "@/lib/base-path"
import { STEP_VIDEO, WORKS_APP_PASSWORD_URL } from "@/lib/mail/connect-steps"
import { cn } from "@/lib/utils"
import { clearPipLog, pipEnvLines, pipLog, readPipLog, requestVideoPip, watchPip, type PipLogLine } from "./pip-log"

export function WorksGuide() {
  const video = useRef<HTMLVideoElement>(null)
  const [debug, setDebug] = useState(false)
  const [lines, setLines] = useState<PipLogLine[]>([])
  const [env, setEnv] = useState<string[]>([])

  useEffect(() => {
    const d = new URLSearchParams(location.search).get("debug") === "1"
    setDebug(d)
    if (!d) return
    setEnv(pipEnvLines())
    setLines(pipLog("안내 페이지 열림"))
    return video.current ? watchPip(video.current, setLines) : undefined
  }, [])

  function go() {
    const v = video.current
    if (!v) return
    const called = requestVideoPip(v)
    if (debug) setLines(pipLog(`단추 — ${called} + 웍스 새 탭`))
    // 링크는 막지 않는다 — 같은 클릭으로 웍스가 새 탭에 열린다
  }

  return (
    <main data-works-guide className="mx-auto flex min-h-dvh w-full max-w-[420px] flex-col gap-4 p-4">
      <video
        ref={video}
        data-works-guide-video
        src={apiUrl(STEP_VIDEO.src)}
        muted
        playsInline
        autoPlay
        loop
        preload="auto"
        className="w-full rounded-2xl bg-black"
      />
      <a
        href={WORKS_APP_PASSWORD_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-works-guide-go
        onClick={go}
        className={cn(buttonVariants(), "h-[44px] w-full justify-between rounded-xl text-[14px]")}
      >
        안내 띄우고 웍스 열기
        <HugeiconsIcon icon={LinkSquare02Icon} size={16} aria-hidden />
      </a>
      {debug && (
        <section data-works-guide-log className="glass rounded-2xl p-3 text-[12px] leading-relaxed">
          {env.map((l) => (
            <div key={l}>{l}</div>
          ))}
          <ol className="mt-2 border-t border-foreground/10 pt-2">
            {lines.map((l, i) => (
              <li key={i}>
                <span className="text-muted-foreground">{l.t}</span> {l.msg}
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="mt-2 h-[44px] text-muted-foreground"
            onClick={() => {
              clearPipLog()
              setLines(readPipLog())
            }}
          >
            기록 지우기
          </button>
        </section>
      )}
    </main>
  )
}
