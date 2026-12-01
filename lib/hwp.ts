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

// ─── 만들기 ─────────────────────────────────────────────────────────
// 옴니스 create_file 의 hwp(lib/agent/doc-files.ts). 한컴 2010 빈 문서 틀(rhwp 내장)에 문단 · 표를 넣고 HWP 5.x 로 낸다.
// 글꼴 · 쪽 설정은 틀 그대로(함초롬). 모양은 제목 · 소제목 굵기와 크기, **굵게**, 표 머리줄 굵게만 정한다.

/** docx 와 같은 마크다운 덩어리(lib/agent/doc-files.ts markdownBlocks) — 여기서는 모양만 안다 */
export type HwpBlock =
  | { type: "heading"; level: 1 | 2 | 3; text: string }
  | { type: "bullet"; text: string }
  | { type: "numbered"; n: number; text: string }
  | { type: "table"; rows: string[][] }
  | { type: "paragraph"; text: string }

/** 「**굵게**」 를 걷어 낸 글과 굵게 칠할 구간(글자 위치) */
export function boldRanges(text: string): { plain: string; bold: [number, number][] } {
  let plain = ""
  const bold: [number, number][] = []
  for (const part of text.split(/(\*\*[^*]+\*\*)/g)) {
    if (!part) continue
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const inner = part.slice(2, -2)
      bold.push([plain.length, plain.length + inner.length])
      plain += inner
    } else plain += part
  }
  return { plain, bold }
}

const HEADING_SIZE = { 1: 1400, 2: 1300, 3: 1200 } as const

export async function buildHwp(title: string, blocks: HwpBlock[]): Promise<Buffer> {
  const m = await rhwp()
  const doc = m.HwpDocument.createEmpty()
  try {
    doc.createBlankDocument()
    const ok = (r: string, what: string) => {
      const j = JSON.parse(r) as { ok?: boolean; error?: string }
      if (j.ok === false || j.error) throw new Error(`한글 문서를 만들지 못했습니다(${what}): ${j.error ?? r}`)
      return j
    }
    // 새 문단은 앞 문단의 글자 · 문단 모양을 물려받는다(한컴과 같다). 틀의 기본 모양을 읽어 두고 줄마다 되돌린다
    const base = JSON.parse(doc.getCharPropertiesAt(0, 0, 0)) as { fontSize?: number }
    const BODY = { bold: false, fontSize: base.fontSize ?? 1000 }
    const BODY_PARA = JSON.stringify({ alignment: "justify" })
    // 빈 첫 문단을 먼저 갈라 기본 모양 문단(1)을 남기고, 제목은 0 에 — 가운데 · 굵게 · 16pt
    ok(doc.splitParagraph(0, 0, 0), "첫 문단")
    doc.insertText(0, 0, 0, title)
    ok(doc.applyCharFormat(0, 0, 0, title.length, JSON.stringify({ bold: true, fontSize: 1600 })), "제목")
    ok(doc.applyParaFormat(0, 0, JSON.stringify({ alignment: "center" })), "제목 정렬")
    let p = 1
    /** 표 뒤에 생긴 빈 문단 — 다음 글은 새 문단을 열지 않고 여기에 쓴다 */
    let afterTable = false
    /** 지금 문단 뒤에 새 문단을 열고 글을 넣는다 */
    const line = (text: string, char: Record<string, unknown> = {}) => {
      if (!afterTable) p = (ok(doc.splitParagraph(0, p, doc.getParagraphLength(0, p)), "문단") as { paraIdx: number }).paraIdx
      afterTable = false
      ok(doc.applyParaFormat(0, p, BODY_PARA), "문단 모양")
      const { plain, bold } = boldRanges(text)
      if (!plain) return
      doc.insertText(0, p, 0, plain)
      ok(doc.applyCharFormat(0, p, 0, plain.length, JSON.stringify({ ...BODY, ...char })), "글자 모양")
      for (const [a, b] of bold) ok(doc.applyCharFormat(0, p, a, b, JSON.stringify({ bold: true })), "굵게")
    }
    for (const b of blocks) {
      if (b.type === "heading") line(b.text, { bold: true, fontSize: HEADING_SIZE[b.level] })
      else if (b.type === "bullet") line(`• ${b.text}`)
      else if (b.type === "numbered") line(`${b.n}. ${b.text}`)
      else if (b.type === "paragraph") b.text.split("\n").forEach((t) => line(t))
      else {
        const cols = Math.max(...b.rows.map((r) => r.length))
        if (!cols) continue
        const t = ok(
          doc.createTableEx(JSON.stringify({ sectionIdx: 0, paraIdx: p, charOffset: doc.getParagraphLength(0, p), rowCount: b.rows.length, colCount: cols })),
          "표",
        ) as { paraIdx: number; controlIdx: number }
        b.rows.forEach((row, ri) =>
          row.forEach((raw, ci) => {
            const text = boldRanges(raw).plain
            if (!text) return
            const cell = ri * cols + ci
            ok(doc.insertTextInCell(0, t.paraIdx, t.controlIdx, cell, 0, 0, text), "표 칸")
            ok(doc.applyCharFormatInCell(0, t.paraIdx, t.controlIdx, cell, 0, 0, text.length, JSON.stringify({ ...BODY, bold: ri === 0 })), "표 칸 글자")
          }),
        )
        // 표는 제 문단에 들어가고 그 뒤에 빈 문단이 생긴다 — 다음 글은 마지막 문단에서 잇는다
        p = doc.getParagraphCount(0) - 1
        afterTable = true
      }
    }
    return Buffer.from(doc.exportHwp())
  } finally {
    doc.free()
  }
}

/** 만든 한글 파일을 처음부터 다시 연다 — OLE 머리 · rhwp 로 열기 · 쪽 수 · 제목 글. 어긋나면 던진다 */
export async function verifyHwp(buf: Uint8Array, title?: string): Promise<{ pages: number; chars: number }> {
  if (buf.length < 512 || Buffer.from(buf.subarray(0, 8)).toString("hex") !== "d0cf11e0a1b11ae1") throw new Error("한글(HWP 5.x) 파일이 아닙니다")
  let r: { text: string; pages: number }
  try {
    r = await hwpToText(buf)
  } catch (e) {
    throw new Error(`한글 파일을 다시 열지 못했습니다: ${e instanceof Error ? e.message : e}`)
  }
  if (r.pages < 1) throw new Error("한글 파일에 쪽이 없습니다")
  if (title && !r.text.includes(title)) throw new Error("문서에서 제목을 찾지 못했습니다")
  return { pages: r.pages, chars: r.text.length }
}
