/** 회의록 첨부 파일 시각. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { attachKindLabel, exifTime, fileNameTime, fileTimeLabel, meetingTimeMismatch, readFileTime } from "./meeting-file-time"

test("Zoom 녹화 이름은 UTC — 12/10 웨비나 녹화는 12/8 11:02 서울", () => {
  assert.deepEqual(fileNameTime("GMT20261208-020214_Recording_1920x1080.mp4"), { date: "2026-12-08", time: "11:02", source: "zoom" })
})

test("Zoom UTC 가 서울에서 다음 날로 넘어간다", () => {
  assert.deepEqual(fileNameTime("GMT20261208-160000_Recording.m4a"), { date: "2026-12-09", time: "01:00", source: "zoom" })
})

test("카톡 · 갤럭시 · 안드로이드 스크린샷 이름은 서울 시각 그대로", () => {
  assert.deepEqual(fileNameTime("KakaoTalk_20261208_110214123.jpg"), { date: "2026-12-08", time: "11:02", source: "name" })
  assert.deepEqual(fileNameTime("20261208_110214.mp4"), { date: "2026-12-08", time: "11:02", source: "name" })
  assert.deepEqual(fileNameTime("Screenshot_20261208-110214_Kakao.jpg"), { date: "2026-12-08", time: "11:02", source: "name" })
  assert.deepEqual(fileNameTime("IMG_20261208_110214.jpg"), { date: "2026-12-08", time: "11:02", source: "name" })
})

test("맥 스크린샷 · 화면 기록 이름 — 오전 · 오후 · AM · PM", () => {
  assert.deepEqual(fileNameTime("스크린샷 2026-12-08 오후 2.05.09.png"), { date: "2026-12-08", time: "14:05", source: "name" })
  assert.deepEqual(fileNameTime("스크린샷 2026-12-08 오전 12.05.09.png"), { date: "2026-12-08", time: "00:05", source: "name" })
  assert.deepEqual(fileNameTime("Screen Recording 2026-12-08 at 11.02.14 AM.mov"), { date: "2026-12-08", time: "11:02", source: "name" })
  assert.deepEqual(fileNameTime("rec_2026-12-08_17-30-00.m4a"), { date: "2026-12-08", time: "17:30", source: "name" })
})

test("거부 — 시각이 없거나 있을 수 없는 이름", () => {
  assert.equal(fileNameTime("IMG_1234.HEIC"), null)
  assert.equal(fileNameTime("회의자료_최종.pdf"), null)
  assert.equal(fileNameTime("20261308_110214.jpg"), null) // 13월
  assert.equal(fileNameTime("20260230_110214.jpg"), null) // 2월 30일
  assert.equal(fileNameTime("20261208_250214.jpg"), null) // 25시
  assert.equal(fileNameTime("120261208_110214.jpg"), null) // 앞에 숫자가 붙은 긴 번호
  assert.equal(fileNameTime("GMT20261208-990214.mp4"), null)
})

/** 작은 JPEG — SOI + APP1(Exif) 하나. tags: ExifIFD 의 (태그, 글) */
function jpeg(tags: [number, string][], le = true): Uint8Array<ArrayBuffer> {
  const b: number[] = []
  const u16 = (n: number) => (le ? b.push(n & 0xff, n >> 8) : b.push(n >> 8, n & 0xff))
  const u32 = (n: number) => (le ? b.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24) : b.push(n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff))
  // TIFF 머리
  b.push(...(le ? [0x49, 0x49] : [0x4d, 0x4d]))
  u16(42)
  u32(8)
  // IFD0 — ExifIFD 가리킴 하나
  u16(1)
  u16(0x8769)
  u16(4)
  u32(1)
  u32(8 + 2 + 12 + 4)
  u32(0)
  // ExifIFD
  const exifAt = b.length
  const dataAt = exifAt + 2 + tags.length * 12 + 4
  let cursor = dataAt
  u16(tags.length)
  for (const [tag, s] of tags) {
    const n = s.length + 1
    u16(tag)
    u16(2)
    u32(n)
    u32(cursor)
    cursor += n
  }
  u32(0)
  for (const [, s] of tags) b.push(...[...s].map((c) => c.charCodeAt(0)), 0)
  const app1 = [..."Exif\0\0"].map((c) => c.charCodeAt(0)).concat(b)
  const size = app1.length + 2
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, size >> 8, size & 0xff, ...app1, 0xff, 0xd9])
}

test("사진 EXIF DateTimeOriginal — 시간대가 없으면 서울", () => {
  assert.deepEqual(exifTime(jpeg([[0x9003, "2026:12:08 11:02:14"]])), { date: "2026-12-08", time: "11:02", source: "exif" })
  assert.deepEqual(exifTime(jpeg([[0x9003, "2026:12:08 11:02:14"]], false)), { date: "2026-12-08", time: "11:02", source: "exif" })
})

test("EXIF OffsetTimeOriginal 이 있으면 그 시간대로 읽어 서울로 옮긴다", () => {
  const t = exifTime(jpeg([[0x9003, "2026:12:07 21:02:14"], [0x9011, "-05:00"]]))
  assert.deepEqual(t, { date: "2026-12-08", time: "11:02", source: "exif" })
})

test("거부 — JPEG 아님 · EXIF 없음 · 날짜 모양이 아님", () => {
  assert.equal(exifTime(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null)
  assert.equal(exifTime(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null)
  assert.equal(exifTime(jpeg([[0x9003, "    :  :     :  :  "]])), null)
  assert.equal(exifTime(jpeg([[0x0132, "2026:12:08 11:02:14"]])), null) // 수정 시각(DateTime)은 쓰지 않는다
  assert.equal(exifTime(jpeg([[0x9003, "2026:12:08 11:02:14"]]).subarray(0, 20)), null) // 잘린 파일
})

const fakeFile = (name: string, type: string, bytes: Uint8Array<ArrayBuffer> = new Uint8Array()) => ({ name, type, slice: () => new Blob([bytes]) })

test("readFileTime — 이름이 EXIF 보다 먼저, lastModified 는 보지 않는다", async () => {
  const photo = jpeg([[0x9003, "2026:12:01 09:00:00"]])
  assert.equal((await readFileTime(fakeFile("KakaoTalk_20261208_110214123.jpg", "image/jpeg", photo)))?.source, "name")
  assert.deepEqual(await readFileTime(fakeFile("IMG_1234.jpg", "image/jpeg", photo)), { date: "2026-12-01", time: "09:00", source: "exif" })
  assert.equal(await readFileTime(Object.assign(fakeFile("발표.pdf", "application/pdf"), { lastModified: Date.UTC(2026, 11, 8) })), null)
})

test("첨부 종류 이름", () => {
  assert.equal(attachKindLabel("GMT20261208-020214_Recording_1920x1080.mp4", ""), "녹화")
  assert.equal(attachKindLabel("음성.m4a", "audio/mp4"), "녹음")
  assert.equal(attachKindLabel("a.jpg", "image/jpeg"), "사진")
  assert.equal(attachKindLabel("a.pdf", "application/pdf"), "파일")
})

test("어긋남 — 12/9 종일로 적고 12/8 녹화를 붙이면 알린다", () => {
  const rec = { name: "GMT20261208-020214_Recording_1920x1080.mp4", kindLabel: "녹화", time: fileNameTime("GMT20261208-020214_Recording_1920x1080.mp4") }
  const hit = meetingTimeMismatch([rec], "2026-12-09")
  assert.ok(hit)
  assert.equal(fileTimeLabel(hit), "첨부 녹화 2026.12.08 11:02")
})

test("어긋나지 않음 — 날짜가 같거나, 시각을 못 읽었거나, 같은 날 첨부가 하나라도 있다", () => {
  const at = (name: string) => ({ name, kindLabel: "사진", time: fileNameTime(name) })
  assert.equal(meetingTimeMismatch([at("20261208_110214.jpg")], "2026-12-08"), null)
  assert.equal(meetingTimeMismatch([at("자료.pdf")], "2026-12-09"), null)
  assert.equal(meetingTimeMismatch([], "2026-12-09"), null)
  assert.equal(meetingTimeMismatch([at("20261207_180000.jpg"), at("20261209_100000.jpg")], "2026-12-09"), null)
  assert.equal(meetingTimeMismatch([at("자료.pdf"), at("20261207_180000.jpg")], "2026-12-09")?.name, "20261207_180000.jpg")
})
