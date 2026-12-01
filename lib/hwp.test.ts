// 한글 본문 읽기(lib/hwp.ts) — 회사 파일은 공개 저장소에 넣지 않는다. rhwp 로 직접 만든 HWP · HWPX 로 왕복한다.
// 실제 회사 파일 확인은 PR 본문에 적었다(로컬에서만).
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { boldRanges, buildHwp, hwpToText, isHwpName, tidyHwpText, verifyHwp, wasmPath } from "./hwp"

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

test("**굵게** 구간 — 표시를 걷고 글자 위치를 돌려준다", () => {
  assert.deepEqual(boldRanges("완료 **3건** 과 **진행**"), { plain: "완료 3건 과 진행", bold: [[3, 5], [8, 10]] })
  assert.deepEqual(boldRanges("굵게 없음 ** 홀로"), { plain: "굵게 없음 ** 홀로", bold: [] })
})

test("만들기 — 제목 · 소제목 · 목록 · 표 · 문단 순서대로, 표 뒤 글도 이어진다", async () => {
  const buf = await buildHwp("가상 주간 보고", [
    { type: "heading", level: 1, text: "이번 주" },
    { type: "bullet", text: "인증 탭 **완료**" },
    { type: "numbered", n: 2, text: "이식 161건" },
    { type: "table", rows: [["항목", "담당"], ["NEP", "팀장"], ["한 칸만"]] },
    { type: "paragraph", text: "표 뒤 문단\n둘째 줄" },
  ])
  const v = await verifyHwp(buf, "가상 주간 보고")
  assert.equal(v.pages, 1)
  const { text } = await hwpToText(buf)
  assert.equal(text, "가상 주간 보고\n\n이번 주\n• 인증 탭 완료\n2. 이식 161건\n\n항목\n담당\nNEP\n팀장\n한 칸만\n\n표 뒤 문단\n둘째 줄")
})

test("만들기 — 새 문단이 제목 · 소제목 모양을 물려받지 않는다(한컴에서 전부 가운데 · 굵게로 보이던 문제)", async () => {
  const buf = await buildHwp("가상 제목", [{ type: "heading", level: 1, text: "소제목" }, { type: "bullet", text: "본문 **굵게** 보통" }])
  const m = await import("@rhwp/core")
  const doc = new m.HwpDocument(new Uint8Array(buf))
  try {
    const char = (p: number, o: number) => JSON.parse(doc.getCharPropertiesAt(0, p, o)) as { bold: boolean; fontSize: number }
    const align = (p: number) => (JSON.parse(doc.getParaPropertiesAt(0, p)) as { alignment: string }).alignment
    assert.deepEqual([char(0, 0).bold, char(0, 0).fontSize, align(0)], [true, 1600, "center"]) // 제목
    assert.deepEqual([char(2, 0).bold, char(2, 0).fontSize, align(2)], [true, 1400, "justify"]) // 소제목
    assert.deepEqual([char(3, 0).bold, char(3, 0).fontSize, align(3)], [false, 1000, "justify"]) // 「• 본문」
    assert.equal(char(3, 6).bold, true) // 「굵게」
    assert.equal(char(3, 9).bold, false) // 「보통」
  } finally {
    doc.free()
  }
})
