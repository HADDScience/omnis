// 회의록 PDF(회사 회의록 한글 서식의 표) — 실행: pnpm test:unit
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PDFDocument, PDFName, PDFDict } from "pdf-lib"
import { buildMeetingPdf, contentLines, koreanWhen, meetingPdfName, peopleRows, resultLines, type MeetingPdfInput } from "./meeting-note-pdf"

const dir = join(process.cwd(), "assets/fonts")
const fonts = {
  regular: readFileSync(join(dir, "NanumSquare_acR.ttf")),
  bold: readFileSync(join(dir, "NanumSquare_acB.ttf")),
  extraBold: readFileSync(join(dir, "NanumSquare_acEB.ttf")),
}

const base = (o: Partial<MeetingPdfInput> = {}): MeetingPdfInput => ({
  title: "시험 미팅",
  project: null,
  author: "가나다",
  when: "2026.12.09(수) 15:00~17:00",
  place: "회의실",
  kindLabel: "외부 미팅",
  pressLabel: null,
  orgText: "시험기관",
  people: [{ name: "가나다", affiliation: null, inside: true }],
  agenda: [{ title: "안건 하나", owner: null, notes: ["메모 한 줄"] }],
  takeaways: "결과 하나",
  ...o,
})

test("일시 — 서식처럼 「2026년 12월 9일(수) 15:00~17:00」", () => {
  assert.equal(koreanWhen("2026.12.09(수) 15:00~17:00"), "2026년 12월 9일(수) 15:00~17:00")
  assert.equal(koreanWhen("2026.01.05(월) 종일"), "2026년 1월 5일(월) 종일")
  assert.equal(koreanWhen("모름"), "모름")
})

test("회의 내용 · 결과 줄 — 「1. 안건」 아래 「- 메모」, 결과는 줄마다 「- 」", () => {
  const l = contentLines([{ title: "가", owner: "나", notes: ["x"] }, { title: "다", owner: null, notes: [] }])
  assert.deepEqual(l.map((x) => x.text), ["1. 가 (나)", "- x", "", "2. 다"])
  assert.deepEqual(resultLines("하나\n\n- 둘\n· 셋"), ["- 하나", "- 둘", "- 셋"])
  assert.deepEqual(resultLines(null), [])
})

test("참석자 표 — 한 줄에 둘, 왼쪽부터 위에서 아래로, 적어도 두 줄", () => {
  const p = (n: string) => ({ name: n, affiliation: null, inside: true })
  assert.deepEqual(peopleRows([]).length, 2)
  assert.deepEqual(peopleRows([p("a"), p("b"), p("c")]).map((r) => r.map((x) => x?.name ?? null)), [["a", "c"], ["b", null]])
  assert.equal(peopleRows(Array.from({ length: 7 }, (_, i) => p(String(i)))).length, 4)
})

test("파일 이름 — 서울 날짜 · 못 쓰는 글자 빼기", () => {
  assert.equal(meetingPdfName("2026-12-09T16:00:00.000Z", 'a/b:"c"'), "회의록_2026-12-10_a b c.pdf")
  assert.equal(meetingPdfName("2026-12-09T01:00:00.000Z", "  "), "회의록_2026-12-09_제목없음.pdf")
})

/** 넣은 글꼴 이름 — FontFile2 가 있는(통째로 넣은) 것만 */
async function embeddedFonts(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes)
  const out: string[] = []
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of("Type")) === PDFName.of("FontDescriptor") && obj.get(PDFName.of("FontFile2")))
      out.push(String(obj.get(PDFName.of("FontName"))))
  }
  return out
}

test("PDF — 한글 글꼴 셋을 통째로 넣는다(시스템 글꼴에 기대지 않는다)", async () => {
  const bytes = await buildMeetingPdf(base(), fonts, { company: "시험회사" })
  const names = await embeddedFonts(bytes)
  assert.equal(names.length, 3)
  assert.ok(names.every((n) => n.includes("NanumSquare")), names.join())
  const doc = await PDFDocument.load(bytes)
  assert.equal(doc.getPageCount(), 1)
  assert.equal(doc.getTitle(), "회의록 — 시험 미팅")
})

test("PDF — 기사화 여부가 없어도(#348 전) · 빈 칸이 많아도 만들어진다, 길면 쪽을 넘긴다", async () => {
  const empty = await buildMeetingPdf(base({ place: null, orgText: null, people: [], agenda: [], takeaways: null, pressLabel: null }), fonts)
  assert.equal((await PDFDocument.load(empty)).getPageCount(), 1)
  const long = await buildMeetingPdf(
    base({ pressLabel: "기사화", agenda: Array.from({ length: 30 }, (_, i) => ({ title: `안건 ${i}`, owner: null, notes: ["메모 ".repeat(60), "둘째 줄"] })) }),
    fonts,
  )
  assert.ok((await PDFDocument.load(long)).getPageCount() >= 3)
  // 글꼴에 없는 글자(이모지)가 섞여도 멈추지 않는다
  await buildMeetingPdf(base({ title: "이모지 🎉 섞인 제목" }), fonts)
})
