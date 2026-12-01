// 한글(HWP · HWPX) 본문 읽기 — rhwp(@rhwp/core, Rust → WebAssembly, MIT)로 서버 함수 안에서 연다.
// 네이티브 바이너리 · 외부 프로그램이 없어 Vercel 서버리스에서 그대로 돈다.
// wasm 은 node_modules 에서 fs 로 읽는다 — 파일 추적이 따라가도록 next.config.mjs 의 outputFileTracingIncludes 에 적었다.
// 시험: lib/hwp.test.ts (직접 만든 HWP 로 왕복)
import { readFileSync } from "node:fs"
import { join } from "node:path"

type Rhwp = typeof import("@rhwp/core")
let ready: Promise<Rhwp> | null = null

/**
 * rhwp 는 쪽을 나누려고 글자 폭을 재는 함수(globalThis.measureTextWidth)를 부른다. 브라우저는 canvas 로 재지만
 * 서버에는 canvas 가 없다. 본문 글만 꺼내므로 대략의 폭(한중일 글자는 1em, 나머지 0.55em)이면 충분하다 — 쪽 수가
 * 한컴과 조금 다를 수 있지만 글 순서 · 내용은 같다.
 */
function approxWidth(font: string, text: string): number {
  const px = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16)
  let w = 0
  for (const ch of text) w += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? px : px * 0.55
  return w
}

export function wasmPath(): string {
  return join(process.cwd(), "node_modules", "@rhwp", "core", "rhwp_bg.wasm")
}

async function rhwp(): Promise<Rhwp> {
  ready ??= (async () => {
    const g = globalThis as { measureTextWidth?: (font: string, text: string) => number }
    g.measureTextWidth ??= approxWidth
    const m = await import("@rhwp/core")
    m.initSync({ module: readFileSync(wasmPath()) })
    return m
  })().catch((err) => {
    ready = null // 다음 호출에서 다시 시도
    throw err
  })
  return ready
}

/** 한컴의 「글만 저장」 과 같은 글(문단 · 표 칸 순서)을 줄바꿈 \n 으로. 빈 줄은 두 줄까지만 */
export function tidyHwpText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export const HWP_EXTS = ["hwp", "hwpx"] as const

export function isHwpName(name: string): boolean {
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  return (HWP_EXTS as readonly string[]).includes(ext)
}

/** HWP · HWPX 파일의 본문 글과 쪽 수. 암호 문서 · 깨진 파일은 던진다 — 부르는 쪽이 「열지 못했다」 로 바꾼다 */
export async function hwpToText(bytes: Uint8Array): Promise<{ text: string; pages: number }> {
  const m = await rhwp()
  const doc = new m.HwpDocument(bytes)
  try {
    const pages = doc.pageCount()
    const raw = JSON.parse(doc.getTextFileUnicode()) as unknown
    return { text: tidyHwpText(typeof raw === "string" ? raw : ""), pages }
  } finally {
    doc.free()
  }
}
