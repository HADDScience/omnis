/** 옴니스 답의 사진 묶음. 실행: pnpm test:unit */
import { test } from "node:test"
import assert from "node:assert/strict"

import { ALBUM_GAP_MS, albumPhotos, albumRows, albumTiles, albumRunOf, albumRuns, citedNumbers, isChatAlbumImage, isPhotoOnly, mergeAlbumRuns } from "./photo-album"

test("줄 나누기 — 3장 줄을 기본으로, 1장만 남는 줄은 만들지 않는다", () => {
  assert.deepEqual(albumRows(0), [])
  assert.deepEqual(albumRows(1), [1])
  assert.deepEqual(albumRows(2), [2])
  assert.deepEqual(albumRows(3), [3])
  assert.deepEqual(albumRows(4), [2, 2])
  assert.deepEqual(albumRows(5), [3, 2])
  assert.deepEqual(albumRows(6), [3, 3])
  assert.deepEqual(albumRows(7), [3, 2, 2])
  assert.deepEqual(albumRows(8), [3, 3, 2])
  assert.deepEqual(albumRows(10), [3, 3, 2, 2])
  for (let n = 1; n <= 30; n++) {
    const rows = albumRows(n)
    assert.equal(rows.reduce((a, b) => a + b, 0), n)
    if (n > 1) assert.ok(rows.every((r) => r >= 2), `${n}장에 1장 줄`)
  }
})

test("각주 번호 — 묶음 · 범위를 펼치고, 범위 밖 괄호는 버린다", () => {
  assert.deepEqual([...citedNumbers("부스 사진입니다 [1, 3-5]. 근거 [7]", 8)].sort(), [1, 3, 4, 5, 7])
  assert.deepEqual([...citedNumbers("2024-2025 [2024-2025] 기간 [9]", 8)], [])
})

test("묶음 사진 — 답이 가리킨 사진만, 출처 순서대로", () => {
  const sources = [
    { id: "a", source: "PHOTO" },
    { id: "b", source: "TASK" },
    { id: "c", source: "PHOTO" },
    { id: "d", source: "PHOTO" },
  ]
  const got = albumPhotos("행사 부스 사진입니다 [4, 1, 2]", sources)
  assert.deepEqual(got.map((g) => [g.photo.id, g.num]), [["a", 1], ["d", 4]])
  assert.deepEqual(albumPhotos("관련 내용을 찾지 못했습니다.", sources), [])
})

// ─── 채팅 사진 묶음 ───

const T0 = Date.parse("2026-12-14T03:00:00Z")
const jpg = (id: string) => ({ id, name: `${id}.jpg`, path: `/f/${id}`, mimeType: "image/jpeg", size: 200_000 })
const msg = (id: string, author: string, sec: number, extra: Record<string, unknown> = {}) => ({
  id,
  content: "",
  createdAt: new Date(T0 + sec * 1000).toISOString(),
  author: { id: author },
  files: [jpg(`f-${id}`)],
  task: null as { id: string } | null,
  ...extra,
})
const ids = (runs: { id: string }[][]) => runs.map((r) => r.map((m) => m.id))

test("사진만 글 — 글 · 답장 · 회의록 · 보내지 못한 글 · 사진 아닌 파일은 아니다", () => {
  assert.equal(isPhotoOnly(msg("a", "u1", 0), isChatAlbumImage), true)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { content: "보세요" }), isChatAlbumImage), false)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { replyTo: { id: "x" } }), isChatAlbumImage), false)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { _failed: "실패" }), isChatAlbumImage), false)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { deletedAt: "2026-12-14" }), isChatAlbumImage), false)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { files: [{ ...jpg("p"), mimeType: "application/pdf" }] }), isChatAlbumImage), false)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { files: [{ ...jpg("p"), mimeType: "image/svg+xml" }] }), isChatAlbumImage), false)
  assert.equal(isPhotoOnly(msg("a", "u1", 0, { files: [] }), isChatAlbumImage), false)
})

test("묶음 — 같은 사람이 짧은 간격으로 연달아 보낸 사진 글만, 사이에 글 · 다른 사람 · 간격이 끼면 끊는다", () => {
  const list = [
    msg("a", "u1", 0), msg("b", "u1", 2), msg("c", "u1", 5), // 한 번에 고른 세 장
    msg("d", "u2", 6), // 다른 사람
    msg("e", "u1", 7), msg("f", "u1", 7 + ALBUM_GAP_MS / 1000 + 1), // 간격이 길다
    msg("g", "u1", 200), msg("h", "u1", 201, { content: "이거요" }), msg("i", "u1", 202), // 글이 끼었다
  ]
  assert.deepEqual(ids(albumRuns(list, isChatAlbumImage)), [["a", "b", "c"], ["d"], ["e"], ["f"], ["g"], ["h"], ["i"]])
})

test("묶음 — 보내는 중인 글(쓴 사람 me)도 앞서 보낸 내 사진과 이어 붙는다, 업무가 다르면 끊는다", () => {
  const list = [msg("a", "u1", 0), msg("temp-1", "me", 1, { files: [{ ...jpg("up"), _uploading: true }] }), msg("x", "u1", 2, { task: { id: "t1" } })]
  const merged = mergeAlbumRuns(list, "u1")
  assert.equal(merged.length, 2)
  assert.deepEqual(merged[0]._album, ["a", "temp-1"])
  assert.equal(merged[0].id, "a")
  assert.equal(merged[0].createdAt, list[0].createdAt)
  type Tagged = { id: string; _messageId?: string }
  assert.deepEqual((merged[0].files as Tagged[]).map((f) => [f.id, f._messageId]), [["f-a", "a"], ["up", "temp-1"]])
  assert.equal(merged[1]._album, undefined)
  assert.equal((merged[1].files as Tagged[])[0]._messageId, undefined, "혼자인 글은 그대로")
})

test("묶음 찾기 — 뷰어는 누른 사진이 든 묶음 전체를 넘겨 본다", () => {
  const list = [msg("a", "u1", 0), msg("b", "u1", 1), msg("c", "u2", 2)]
  assert.deepEqual(albumRunOf(list, "b", isChatAlbumImage)?.map((m) => m.id), ["a", "b"])
  assert.deepEqual(albumRunOf(list, "c", isChatAlbumImage)?.map((m) => m.id), ["c"])
  assert.equal(albumRunOf(list, "z", isChatAlbumImage), null)
})

test("큰 사진도 미리보기 — 20MB 까지는 사진, 넘으면 파일 카드(2026-12-17 IMG_2206 4.8MB)", () => {
  assert.equal(isChatAlbumImage({ mimeType: "image/jpeg", size: 5_069_386 }), true)
  assert.equal(isChatAlbumImage({ mimeType: "image/jpeg", size: 20 * 1024 * 1024 }), true)
  assert.equal(isChatAlbumImage({ mimeType: "image/jpeg", size: 20 * 1024 * 1024 + 1 }), false)
  assert.equal(isChatAlbumImage({ mimeType: "image/svg+xml", size: 1000 }), false)
})

test("묶음 칸 — 9칸까지 그리고 넘치면 마지막 칸에 +N", () => {
  assert.deepEqual(albumTiles(4), { shown: 4, more: 0 })
  assert.deepEqual(albumTiles(9), { shown: 9, more: 0 })
  assert.deepEqual(albumTiles(12), { shown: 9, more: 3 })
  assert.deepEqual(albumRows(6), [3, 3])
})

test("한 글로 보낸 묶음은 앞뒤 사진 글과 합치지 않는다 — 한 장짜리 글끼리만 잇는다", () => {
  const two = (id: string, sec: number) => ({ ...msg(id, "u1", sec), files: [jpg(`${id}1`), jpg(`${id}2`)] })
  const list = [msg("a", "u1", 0), two("b", 5), msg("c", "u1", 10), msg("d", "u1", 12)]
  assert.deepEqual(ids(albumRuns(list, isChatAlbumImage)), [["a"], ["b"], ["c", "d"]])
})
