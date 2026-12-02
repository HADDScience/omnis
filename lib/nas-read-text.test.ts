/** NAS 파일 내용 읽기 규칙 — 형식 · docx 본문 · 자르기와 이어 읽기 · 비밀 가리기. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { clipHeader, clipNasText, docxXmlToText, NAS_READ_CHARS, nasReadKind } from "./nas-read-text"

test("형식 — docx 는 워드, hwp · hwpx 는 한글 자리(#297), 나머지는 첨부와 같은 갈래", () => {
  assert.equal(nasReadKind("계획서.docx"), "docx")
  assert.equal(nasReadKind("계획서.HWP"), "hwp")
  assert.equal(nasReadKind("계획서.hwpx"), "hwp")
  assert.equal(nasReadKind("견적.xlsx"), "sheet")
  assert.equal(nasReadKind("공고.pdf"), "pdf")
  assert.equal(nasReadKind("메모.txt"), "text")
  assert.equal(nasReadKind("사진.JPG"), "image")
  assert.equal(nasReadKind("도면.ai"), "other")
})

test("docx 본문 — 문단은 줄, 탭 · 줄바꿈, 엔티티 풀기, w:t 밖의 글은 버린다", () => {
  const xml = `<?xml version="1.0"?><w:document><w:body>
    <w:p><w:r><w:t>사업명</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">AI &amp; 바이오 </w:t></w:r></w:p>
    <w:p><w:r><w:t>1단계</w:t><w:br/><w:t>2단계 &lt;확정&gt;</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906"/></w:sectPr></w:body></w:document>`
  assert.equal(docxXmlToText(xml), "사업명\tAI & 바이오\n1단계\n2단계 <확정>")
})

test("자르기 — 한 번에 NAS_READ_CHARS, 머리에 이어 읽을 from 을 적는다", () => {
  const raw = "가".repeat(NAS_READ_CHARS + 500)
  const a = clipNasText(raw)
  assert.equal(a.text.length, NAS_READ_CHARS)
  assert.equal(a.to, NAS_READ_CHARS)
  assert.match(clipHeader("/HADD Science/x.txt", 1024, a, "텍스트"), new RegExp(`from=${NAS_READ_CHARS}`))
  const b = clipNasText(raw, a.to)
  assert.equal(b.text.length, 500)
  assert.equal(b.to, b.total)
  assert.doesNotMatch(clipHeader("/HADD Science/x.txt", 1024, b, "텍스트"), /from=/)
})

test("자르기 — from 이 범위를 넘어도 깨지지 않는다", () => {
  const c = clipNasText("짧은 글", 999)
  assert.equal(c.text, "")
  assert.equal(c.from, c.total)
})

test("비밀 값 — 자르기 전에 가린다", () => {
  const key = "sk-ant-api03-" + "A".repeat(40)
  const c = clipNasText(`설정\nANTHROPIC_API_KEY=${key}\n끝`)
  assert.ok(!c.text.includes(key))
  assert.ok(c.redacted >= 1)
  assert.match(clipHeader("/HADD Science/.env", null, c, "텍스트"), /비밀 값 \d+개 가림/)
})
