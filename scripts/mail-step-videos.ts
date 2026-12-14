/**
 * 폰 PiP 안내 영상 만들기 — 웍스에서 할 1~4단계 그림(lib/mail/step-frame.ts)을 STEP_VIDEO.perStep 초씩 이어 붙인
 * 무음 H.264 mp4 한 개. 화면은 이것을 반복 재생해 단계가 저절로 넘어가게 한다.
 * 아이폰 PiP 는 canvas 스트림을 넣으면 빈 화면이라 진짜 영상 파일을 띄운다.
 *
 *   pnpm exec tsx scripts/mail-step-videos.ts      # public/mail-steps/works-steps.mp4
 *
 * 필요: ffmpeg(libx264), Playwright 크로미움(PLAYWRIGHT_BROWSERS_PATH). 단계 문구 · 그림을 바꾸면 다시 돌려 커밋한다.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { chromium } from "@playwright/test"
import os from "node:os"
import { MAIL_APP_NAME, STEP_VIDEO, WORKS_STEPS } from "../lib/mail/connect-steps"
import { STEP_FRAME, drawStepFrame } from "../lib/mail/step-frame"

const OUT = path.join(process.cwd(), "public", "mail-steps")
const SEG = STEP_VIDEO.perStep

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mail-steps-"))
  const pngs: string[] = []
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await page.setContent("<!doctype html><meta charset=utf-8><body></body>")
  // tsx(esbuild) 가 함수 이름을 지키려 넣는 __name 을 브라우저 쪽에도 둔다. 그리는 코드는 문자열로 넘긴다
  await page.addScriptTag({ content: "window.__name = function (f) { return f }" })
  for (let i = 0; i < WORKS_STEPS.length; i++) {
    const dataUrl = (await page.evaluate(`(() => {
      const draw = (${drawStepFrame.toString()})
      const c = document.createElement("canvas")
      c.width = ${STEP_FRAME.width}
      c.height = ${STEP_FRAME.height}
      draw(c.getContext("2d"), ${i}, ${JSON.stringify(WORKS_STEPS)}, ${JSON.stringify(MAIL_APP_NAME)})
      return c.toDataURL("image/png")
    })()`)) as string
    pngs.push(path.join(tmp, `step-${i + 1}.png`))
    fs.writeFileSync(pngs[i], Buffer.from(dataUrl.split(",")[1], "base64"))
  }
  await browser.close()
  // 정지 그림을 SEG 초씩 이어 붙인다. 단계마다 키프레임 · 무음 · baseline · yuv420p · faststart
  const mp4 = path.join(OUT, path.basename(STEP_VIDEO.src))
  const inputs = pngs.flatMap((p) => ["-loop", "1", "-framerate", "2", "-t", String(SEG), "-i", p])
  const concat = `${pngs.map((_, i) => `[${i}:v]`).join("")}concat=n=${pngs.length}:v=1:a=0,format=yuv420p[v]`
  execFileSync("ffmpeg", [
    "-y", "-loglevel", "error", ...inputs,
    "-filter_complex", concat, "-map", "[v]",
    "-c:v", "libx264", "-tune", "stillimage", "-profile:v", "baseline", "-level", "3.0",
    "-r", "2", "-g", String(SEG * 2), "-sc_threshold", "0",
    "-force_key_frames", `expr:eq(mod(n,${SEG * 2}),0)`, "-an", "-movflags", "+faststart", mp4,
  ])
  console.log(`${path.basename(mp4)} ${fs.statSync(mp4).size} B · ${pngs.length} 단계 × ${SEG}초`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

void main()
