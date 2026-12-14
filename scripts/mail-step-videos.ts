/**
 * 폰 PiP 안내 영상 만들기 — 웍스 연결 단계마다 그림 한 장(lib/mail/step-frame.ts)을 STEP_VIDEO.segment 초씩 이어 붙인
 * 무음 H.264 mp4 한 개. 아이폰 PiP 는 canvas 스트림을 넣으면 빈 화면이라 진짜 영상 파일을 띄운다.
 * 단계가 바뀌면 화면이 그 구간으로 옮긴다(src 를 바꾸지 않아 PiP 가 풀리지 않게).
 *
 *   pnpm exec tsx scripts/mail-step-videos.ts      # public/mail-steps/steps.mp4
 *
 * 필요: ffmpeg(libx264), Playwright 크로미움(PLAYWRIGHT_BROWSERS_PATH). 단계 문구 · 그림을 바꾸면 다시 돌려 커밋한다.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { chromium } from "@playwright/test"
import os from "node:os"
import { MAIL_APP_NAME, STEPS, STEP_VIDEO } from "../lib/mail/connect-steps"
import { STEP_FRAME, drawStepFrame } from "../lib/mail/step-frame"

const OUT = path.join(process.cwd(), "public", "mail-steps")
const SEG = STEP_VIDEO.segment

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mail-steps-"))
  const pngs: string[] = []
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await page.setContent("<!doctype html><meta charset=utf-8><body></body>")
  // tsx(esbuild) 가 함수 이름을 지키려 넣는 __name 을 브라우저 쪽에도 둔다. 그리는 코드는 문자열로 넘긴다
  await page.addScriptTag({ content: "window.__name = function (f) { return f }" })
  for (let i = 0; i < STEPS.length; i++) {
    const dataUrl = (await page.evaluate(`(() => {
      const draw = (${drawStepFrame.toString()})
      const c = document.createElement("canvas")
      c.width = ${STEP_FRAME.width}
      c.height = ${STEP_FRAME.height}
      draw(c.getContext("2d"), ${i}, ${JSON.stringify(STEPS)}, ${JSON.stringify(MAIL_APP_NAME)})
      return c.toDataURL("image/png")
    })()`)) as string
    pngs.push(path.join(tmp, `step-${i + 1}.png`))
    fs.writeFileSync(pngs[i], Buffer.from(dataUrl.split(",")[1], "base64"))
  }
  await browser.close()
  // 정지 그림을 1fps 로 SEG 초씩 이어 붙인다. 구간 시작마다 키프레임(옮길 때 바로 그 그림) · 무음 · baseline · yuv420p · faststart
  const mp4 = path.join(OUT, path.basename(STEP_VIDEO.src))
  const inputs = pngs.flatMap((p) => ["-loop", "1", "-framerate", "1", "-t", String(SEG), "-i", p])
  const concat = `${pngs.map((_, i) => `[${i}:v]`).join("")}concat=n=${pngs.length}:v=1:a=0,format=yuv420p[v]`
  execFileSync("ffmpeg", [
    "-y", "-loglevel", "error", ...inputs,
    "-filter_complex", concat, "-map", "[v]",
    "-c:v", "libx264", "-tune", "stillimage", "-profile:v", "baseline", "-level", "3.0",
    "-r", "1", "-g", String(SEG), "-keyint_min", String(SEG), "-sc_threshold", "0",
    "-force_key_frames", `expr:eq(mod(n,${SEG}),0)`, "-an", "-movflags", "+faststart", mp4,
  ])
  console.log(`${path.basename(mp4)} ${fs.statSync(mp4).size} B · ${pngs.length} 단계 × ${SEG}초`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

void main()
