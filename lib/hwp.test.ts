// 한글 본문 읽기(lib/hwp.ts) — 회사 파일은 공개 저장소에 넣지 않는다. rhwp 로 직접 만든 HWP · HWPX 로 왕복한다.
// 실제 회사 파일 확인은 PR 본문에 적었다(로컬에서만).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { hwpToText, isHwpName, tidyHwpText, wasmPath } from "./hwp"

async function makeDoc(lines: string[]): Promise<{ hwp: Uint8Array; hwpx: Uint8Array }> {
  await hwpToText(new Uint8Array()).catch(() => null) // wasm 초기화(빈 바이트는 던진다)
  const m = await import("@rhwp/core")
  const doc = m.HwpDocument.createEmpty()
  doc.createBlankDocument()
  doc.insertText(0, 0, 0, lines[0])
  let p = 0
  for (const line of lines.slice(1)) {
    p = (JSON.parse(doc.splitParagraph(0, p, doc.getParagraphLength(0, p))) as { paraIdx: number }).paraIdx
    if (line) doc.insertText(0, p, 0, line)
  }
  const t = JSON.parse(doc.createTableEx(JSON.stringify({ sectionIdx: 0, paraIdx: p, charOffset: doc.getParagraphLength(0, p), rowCount: 1, colCount: 2 }))) as { paraIdx: number; controlIdx: number }
  doc.insertTextInCell(0, t.paraIdx, t.controlIdx, 0, 0, 0, "칸 하나")
  doc.insertTextInCell(0, t.paraIdx, t.controlIdx, 1, 0, 0, "칸 둘")
  const out = { hwp: doc.exportHwp(), hwpx: doc.exportHwpx() }
  doc.free()
  return out
}

test("wasm 이 node_modules 자리에 있다 — next.config.mjs 의 파일 추적이 같은 자리를 싣는다", () => {
  assert.ok(existsSync(wasmPath()), wasmPath())
})

test("이름으로 한글 파일을 알아본다", () => {
  assert.equal(isHwpName("공고문.hwp"), true)
  assert.equal(isHwpName("신청서.HWPX"), true)
  assert.equal(isHwpName("보고서.docx"), false)
  assert.equal(isHwpName("hwp"), true) // 확장자 없는 이름 「hwp」 도 끝 조각으로 본다 — 열다 실패하면 부르는 쪽이 이유를 적는다
})

test("글 다듬기 — CRLF 를 \\n 으로, 빈 줄은 두 줄까지, 줄 끝 공백 제거", () => {
  assert.equal(tidyHwpText("가\r\n나  \r\n\r\n\r\n\r\n다\r\n"), "가\n나\n\n다")
})

test("직접 만든 HWP(5.x) 와 HWPX 의 본문 · 표 칸 글을 순서대로 읽는다", async () => {
  const { hwp, hwpx } = await makeDoc(["주간 업무 보고", "1. 이번 주 한 일", "", "2. 다음 주 할 일 — 12/18 16:00 마감"])
  assert.equal(Buffer.from(hwp.subarray(0, 8)).toString("hex"), "d0cf11e0a1b11ae1") // 한글 5.x 는 OLE 복합 문서
  assert.equal(Buffer.from(hwpx.subarray(0, 2)).toString(), "PK") // HWPX 는 zip
  for (const bytes of [hwp, hwpx]) {
    const r = await hwpToText(bytes)
    assert.equal(r.pages, 1)
    assert.equal(r.text, "주간 업무 보고\n1. 이번 주 한 일\n\n2. 다음 주 할 일 — 12/18 16:00 마감\n\n칸 하나\n칸 둘")
  }
})

test("깨진 파일은 던진다 — 부르는 쪽이 「열지 못했다」 로 바꾼다", async () => {
  await assert.rejects(hwpToText(new TextEncoder().encode("한글 파일이 아님")))
})
