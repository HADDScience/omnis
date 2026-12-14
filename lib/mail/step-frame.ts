/**
 * 웍스에서 할 단계(로그인~복사) 한 장을 canvas 에 그린다(640×360) — 폰 PiP 안내 영상(public/mail-steps/works-steps.mp4)의 그림.
 * scripts/mail-step-videos.ts 가 브라우저에서 이 함수를 그대로 돌려 PNG 를 만들고 ffmpeg 로 영상을 만든다.
 * 그래서 바깥 변수를 쓰지 않는다(함수 하나만 문자열로 옮겨도 돌아가게) — 단계 목록 · 앱 이름도 인자로 받는다.
 * 웍스 로고 · 화면 캡처는 쓰지 않고 버튼 모양만 흉내 낸다.
 */
export const STEP_FRAME = { width: 640, height: 360 } as const

export function drawStepFrame(ctx: CanvasRenderingContext2D, step: number, steps: readonly { id: string; title: string }[], appName: string) {
  const W = 640
  const H = 360
  const FONT = `-apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif`
  const BLUE = "#2a73e8"
  const last = steps.length - 1
  const cur = steps[step]

  const rr = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.arcTo(x + w, y, x + w, y + h, r)
    ctx.arcTo(x + w, y + h, x, y + h, r)
    ctx.arcTo(x, y + h, x, y, r)
    ctx.arcTo(x, y, x + w, y, r)
    ctx.closePath()
  }
  const box = (x: number, y: number, w: number, h: number, fill: string, stroke?: string, line = 2) => {
    rr(x, y, w, h, 10)
    ctx.fillStyle = fill
    ctx.fill()
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = line
      ctx.stroke()
    }
  }
  const text = (s: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = "center") => {
    ctx.textAlign = align
    ctx.textBaseline = "middle"
    ctx.font = `${font} ${FONT}`
    ctx.fillStyle = color
    ctx.fillText(s, x, y)
  }

  ctx.fillStyle = "#f4f5f7"
  ctx.fillRect(0, 0, W, H)
  // 진행 점 — 지금 몇 단계인지
  let x = 32
  steps.forEach((_, i) => {
    const w = i === step ? 40 : 14
    rr(x, 30, w, 14, 7)
    ctx.fillStyle = i === step ? BLUE : i < step ? "#9bbcf3" : "#d5d8de"
    ctx.fill()
    x += w + 12
  })
  text(`웍스에서 할 일 ${step + 1}/${steps.length}`, W - 32, 37, "20px", "#6b7280", "right")
  // 번호와 문구
  text(String(step + 1), 32, 100, "bold 40px", BLUE, "left")
  text(cur.title, 66, 100, "bold 34px", "#111", "left")
  // 버튼 모양 그림
  rr(32, 132, W - 64, 150, 18)
  ctx.fillStyle = "#e9ebef"
  ctx.fill()
  const cx = W / 2
  const cy = 207
  if (cur.id === "login") {
    // 웍스 로그인 화면을 흉내 — 이미 로그인돼 있으면 이 화면은 나오지 않는다
    box(cx - 170, cy - 62, 340, 36, "#fff", "#c9ccd3")
    text("아이디", cx - 150, cy - 43, "19px", "#9ca3af", "left")
    box(cx - 170, cy - 18, 340, 36, "#fff", "#c9ccd3")
    text("비밀번호", cx - 150, cy + 1, "19px", "#9ca3af", "left")
    box(cx - 170, cy + 26, 340, 36, BLUE)
    text("로그인", cx, cy + 45, "bold 21px", "#fff")
  } else if (cur.id === "create") {
    box(cx - 160, cy - 34, 320, 68, "#fff", "#c9ccd3")
    text("+ 새 비밀번호 생성", cx, cy + 1, "bold 30px", "#111")
  } else if (cur.id === "name") {
    // 앱 이름은 외워서 쳐야 한다 — 크게
    text("앱 이름", cx - 200, cy - 50, "20px", "#6b7280", "left")
    box(cx - 200, cy - 32, 400, 84, "#fff", BLUE, 4)
    text(appName, cx, cy + 10, "bold 56px", "#111")
  } else if (cur.id === "generate") {
    box(cx - 140, cy - 34, 280, 68, BLUE)
    text("비밀번호 생성", cx, cy + 1, "bold 30px", "#fff")
  } else {
    box(cx - 190, cy - 34, 380, 68, "#fff", "#c9ccd3")
    text("●●●● ●●●● ●●●●", cx - 30, cy + 1, "28px", "#6b7280")
    text("복사", cx + 140, cy + 1, "bold 26px", BLUE)
  }
  const foot = cur.id === "login" ? "이미 로그인돼 있으면 건너뛰기" : step === last ? "복사했으면 옴니스로 돌아가 붙여 넣기" : "복사까지 하고 옴니스로 돌아가기"
  text(foot, cx, 318, "bold 24px", "#374151")
}
