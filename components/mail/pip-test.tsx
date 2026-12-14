"use client"

/**
 * PiP 시험 페이지(/mail/pip-test, 메일 탭 대상자만) — 홈 화면 앱에서 무엇이 되는지 폰으로 1분 안에 확인한다.
 * ① 여기서 PiP ② Safari 앱으로 안내 페이지(?debug=1) 열기 ③ 돌아왔을 때 화면 사건. 기록은 이 기기 · 이 앱에만 남는다.
 */
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { apiUrl } from "@/lib/base-path"
import { STEP_VIDEO, WORKS_GUIDE_PATH, safariUrl } from "@/lib/mail/connect-steps"
import { clearPipLog, pipEnvLines, pipLog, pipOpen, readPipLog, requestVideoPip, watchPip, type PipLogLine } from "./pip-log"

export function PipTest() {
  const video = useRef<HTMLVideoElement>(null)
  const [lines, setLines] = useState<PipLogLine[]>([])
  const [env, setEnv] = useState<string[]>([])

  useEffect(() => {
    setEnv(pipEnvLines())
    setLines(pipLog("시험 페이지 열림"))
    return video.current ? watchPip(video.current, setLines) : undefined
  }, [])

  function pip() {
    const v = video.current
    if (!v) return
    setLines(pipLog(`PiP 단추 — ${requestVideoPip(v)}`))
    window.setTimeout(() => setLines(pipLog(`2초 뒤 PiP ${pipOpen(v) ? "열림" : "안 열림"}`)), 2000)
  }

  function safari() {
    const url = safariUrl(`${location.origin}${apiUrl(WORKS_GUIDE_PATH)}?debug=1`)
    setLines(pipLog("Safari 로 안내 페이지 열기"))
    window.location.href = url
    window.setTimeout(() => setLines(pipLog(`1.5초 뒤 화면 ${document.visibilityState}`)), 1500)
  }

  return (
    <div data-pip-test className="mx-auto flex w-full max-w-[420px] flex-col gap-3 overflow-y-auto p-4 md:pt-14">
      <video ref={video} src={apiUrl(STEP_VIDEO.src)} muted playsInline autoPlay loop preload="auto" className="w-full rounded-2xl bg-black" />
      <div className="text-[12px] leading-relaxed">
        {env.map((l) => (
          <div key={l}>{l}</div>
        ))}
      </div>
      <Button type="button" data-pip-test-pip className="h-[44px] rounded-xl" onClick={pip}>
        ① 여기서 PiP
      </Button>
      <Button type="button" data-pip-test-safari variant="outline" className="h-[44px] rounded-xl" onClick={safari}>
        ② Safari 로 안내 페이지
      </Button>
      <ol data-pip-test-log className="glass rounded-2xl p-3 text-[12px] leading-relaxed">
        {lines.map((l, i) => (
          <li key={i}>
            <span className="text-muted-foreground">{l.t}</span> {l.msg}
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="h-[44px] text-[12px] text-muted-foreground"
        onClick={() => {
          clearPipLog()
          setLines(readPipLog())
        }}
      >
        기록 지우기
      </button>
    </div>
  )
}
