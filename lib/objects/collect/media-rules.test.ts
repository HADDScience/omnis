// 분류 파이프라인 미디어 처리(B)의 규칙. 실행: pnpm test:unit — DB 없이
import { test } from "node:test"
import assert from "node:assert/strict"
import { clipPart, MEDIA, mediaKindOf, ownCaption, planMedia, type MediaFile } from "./media-rules"

const f = (id: string, name: string, mimeType: string, more: Partial<MediaFile> = {}): MediaFile => ({
  id, name, mimeType, size: 1000, description: null, describedAt: null, extractedText: null, extractedAt: null, ...more,
})
const T = new Date("2026-12-15T00:00:00Z")

test("형식 — 사진 · PDF · 한글 · 워드 · 엑셀 · 텍스트, 나머지는 null", () => {
  assert.equal(mediaKindOf("a.JPG", "image/jpeg"), "image")
  assert.equal(mediaKindOf("a.pdf", "application/octet-stream"), "pdf")
  assert.equal(mediaKindOf("a.hwpx", ""), "hwp")
  assert.equal(mediaKindOf("a.docx", "application/octet-stream"), "docx")
  assert.equal(mediaKindOf("a.xlsx", ""), "sheet")
  assert.equal(mediaKindOf("a.csv", "text/csv"), "text")
  assert.equal(mediaKindOf("a.zip", "application/zip"), null)
  assert.equal(mediaKindOf("a.mp4", "video/mp4"), null)
})

test("캐시가 있으면 다시 만들지 않는다 — off 여도 캐시는 쓴다", () => {
  const files = [
    f("p", "p.jpg", "image/jpeg", { description: "설명: 포스터", describedAt: T }),
    f("d", "d.pdf", "application/pdf", { extractedText: "본문", extractedAt: T }),
    f("e", "e.pdf", "application/pdf", { extractedText: "", extractedAt: T }),
    f("n", "n.jpg", "image/jpeg"),
  ]
  for (const mode of ["off", "dry", "on"] as const) {
    const plan = planMedia(files, mode)
    assert.deepEqual(plan.map((s) => s.do), ["cached", "cached", "skip", mode === "off" ? "skip" : "describe"], mode)
  }
})

test("dry · on — 사진은 설명, 문서는 뽑기, 큰 파일 · 모르는 형식은 건너뛴다", () => {
  const plan = planMedia([f("p", "p.png", "image/png"), f("d", "d.docx", ""), f("big", "b.pdf", "application/pdf", { size: MEDIA.maxBytes + 1 }), f("z", "z.zip", "")], "dry")
  assert.deepEqual(plan.map((s) => [s.do, s.do === "skip" ? s.why : ""]), [["describe", ""], ["extract", ""], ["skip", "20MB 초과"], ["skip", "읽지 않는 형식"]])
})

test("사진은 글 하나에 상한까지만 설명한다 — 캐시된 사진은 세지 않는다", () => {
  const cached = f("c", "c.jpg", "image/jpeg", { description: "x", describedAt: T })
  const many = Array.from({ length: MEDIA.imagesPerMessage + 2 }, (_, i) => f(`p${i}`, `${i}.jpg`, "image/jpeg"))
  const plan = planMedia([cached, ...many], "on")
  assert.equal(plan.filter((s) => s.do === "describe").length, MEDIA.imagesPerMessage)
  assert.equal(plan.filter((s) => s.do === "skip").length, 2)
  assert.equal(plan[0].do, "cached")
})

test("C 에 넘기는 길이를 자르고 표시한다", () => {
  assert.equal(clipPart("가나다", 5), "가나다")
  assert.equal(clipPart("가".repeat(10), 4), "가가가가\n…(이하 6자 생략)")
})

test("카톡 사진 자리글은 맥락에서 뺀다", () => {
  assert.equal(ownCaption("Photo"), "")
  assert.equal(ownCaption("12 photos"), "")
  assert.equal(ownCaption("견적서입니다"), " 견적서입니다")
})
