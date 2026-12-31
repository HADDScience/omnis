// 옴니스 답의 사진 묶음 — 카톡의 「묶어 보내기」처럼 여러 장을 한 덩어리 격자로 보인다.
// 화면(components/omnis/photo-album.tsx)이 쓰는 순수 함수만 여기 둔다. 실행: pnpm test:unit

/**
 * 한 줄에 몇 장씩 놓을지. 카톡처럼 3장 줄을 기본으로 하고, 남는 것은 2장 줄로 채운다 —
 * 1장만 남는 줄은 그 한 장이 혼자 커져 묶음이 어색해진다.
 *   1 → [1] · 2 → [2] · 4 → [2, 2] · 5 → [3, 2] · 7 → [3, 2, 2] · 9 → [3, 3, 3]
 */
export function albumRows(n: number): number[] {
  if (n <= 0) return []
  if (n <= 3) return [n]
  const rows: number[] = []
  let left = n
  if (left % 3 === 1) { rows.push(2, 2); left -= 4 }
  else if (left % 3 === 2) { rows.push(2); left -= 2 }
  return [...Array(left / 3).fill(3), ...rows]
}

/** 묶음 격자에 그리는 칸 수 상한 — 넘치면 마지막 칸에 「+N」(남은 장수). 뷰어로는 전부 넘겨 본다 */
export const ALBUM_TILES_MAX = 9

/** n 장 묶음 — 그릴 칸 수와 마지막 칸에 겹칠 남은 장수 */
export function albumTiles(n: number, max = ALBUM_TILES_MAX): { shown: number; more: number } {
  return n > max ? { shown: max, more: n - max } : { shown: Math.max(0, n), more: 0 }
}

/** 각주 토큰 — [1] · [1, 2] · [7-9]. components/omnis/omnis-ask.tsx 의 CITE_TOKEN 과 같은 모양 */
const CITE = /\[(\d+(?:\s*[,，~–-]\s*\d+)*)\]/g

/** 답 본문이 각주로 가리킨 번호(1부터). 범위가 20을 넘으면 연도 같은 것으로 보고 버린다 */
export function citedNumbers(answer: string, max: number): Set<number> {
  const out = new Set<number>()
  for (const m of answer.matchAll(CITE)) {
    const nums: number[] = []
    let ok = true
    for (const part of m[1].split(/\s*[,，]\s*/)) {
      const range = /^(\d+)\s*[~–-]\s*(\d+)$/.exec(part)
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])]
        if (b < a || b - a > 20) { ok = false; break }
        for (let k = a; k <= b; k++) nums.push(k)
      } else nums.push(Number(part))
    }
    if (ok && nums.every((k) => k >= 1 && k <= max)) nums.forEach((k) => out.add(k))
  }
  return out
}

/**
 * 묶음에 넣을 사진 — 답이 각주로 가리킨 사진만, 출처 순서대로.
 * 검색은 됐지만 답이 버린 사진(도면 · 남의 회사 부스)까지 띄우면 묶음이 질문과 어긋난다.
 * 답이 사진을 하나도 가리키지 않으면 묶음을 그리지 않는다.
 */
export function albumPhotos<T extends { source: string }>(answer: string, sources: T[]): { photo: T; num: number }[] {
  const cited = citedNumbers(answer, sources.length)
  return sources
    .map((s, i) => ({ photo: s, num: i + 1 }))
    .filter(({ photo, num }) => photo.source === "PHOTO" && cited.has(num))
}

// ─── 채팅 사진 묶음 ───
import { safeInlineType } from "./file-serving"
import { THUMB_MAX_INPUT_BYTES } from "./thumb"

/**
 * 말풍선에서 사진으로 그리는 첨부 — 그 자리에서 열리는 이미지 형식이고 미리보기를 만들 수 있는 크기(20MB)까지.
 * 4MB 넘는 사진은 R2 로 바로 올라가지만 미리보기는 서버가 같은 문(/thumb)으로 만든다 — 예전에는 큰 첨부라 파일 카드로 보였다(2026-12-17).
 * 더 큰 사진은 원본을 말풍선에 부르지 않게 파일 카드. components/chat/message-list.tsx 와 뷰어가 같이 쓴다
 */
export const isChatAlbumImage = (f: AlbumFile) => !!safeInlineType(f.mimeType)?.startsWith("image/") && f.size <= THUMB_MAX_INPUT_BYTES

// 채팅방은 고른 사진을 한 장씩 따로 보낸다(올리기 · 다시 보내기가 사진마다 따로 돈다, components/chat/chat-panel.tsx sendFilesNow).
// 화면에서는 같은 사람이 짧은 간격으로 연달아 보낸 「사진만 있는 글」 을 카톡 「묶어 보내기」 처럼 한 덩어리 격자로 보인다.

/** 앞 사진 글과 이만큼 안에 온 사진 글만 묶는다 — 여러 장을 한 번에 고르면 몇 초 안에 다 올라간다 */
export const ALBUM_GAP_MS = 60_000

export interface AlbumFile {
  mimeType: string
  size: number
}

export interface AlbumMessage<F extends AlbumFile = AlbumFile> {
  id: string
  content: string
  createdAt: string
  author: { id: string }
  files?: F[] | null
  deletedAt?: string | null
  _isSystem?: boolean
  _failed?: unknown
  replyTo?: unknown
  meeting?: unknown
  weekly?: unknown
  task?: { id: string } | null
}

/** 글 없이 사진만 붙은 글 — 답장 · 회의록 · 주간보고 · 지운 글 · 시스템 글 · 보내지 못한 글은 아니다(따로 고르고 다시 보내야 한다) */
export function isPhotoOnly<F extends AlbumFile>(m: AlbumMessage<F>, isImage: (f: F) => boolean): boolean {
  if (m.content.trim() || m.deletedAt || m._isSystem || m._failed || m.replyTo || m.meeting || m.weekly) return false
  return !!m.files?.length && m.files.every(isImage)
}

/**
 * 연달아 묶일 글끼리 — 입력 순서 그대로 나눈다. 같은 사람(authorKey) · 같은 업무 · 앞 사진 글과 ALBUM_GAP_MS 안 · 같은 날.
 * 묶이지 않는 글은 길이 1 인 묶음이다.
 */
export function albumRuns<F extends AlbumFile, M extends AlbumMessage<F>>(
  messages: M[],
  isImage: (f: F) => boolean,
  authorKey: (m: M) => string = (m) => m.author.id,
): M[][] {
  const runs: M[][] = []
  for (const m of messages) {
    const run = runs.at(-1)
    const prev = run?.at(-1)
    // 한 장짜리 글만 잇는다 — 여러 장을 한 글로 보낸 묶음(2026-12-17~)은 이미 한 덩어리라 앞뒤 글과 합치지 않는다
    const joins =
      !!prev &&
      isPhotoOnly(prev, isImage) &&
      isPhotoOnly(m, isImage) &&
      prev.files!.length === 1 &&
      m.files!.length === 1 &&
      authorKey(prev) === authorKey(m) &&
      (prev.task?.id ?? null) === (m.task?.id ?? null) &&
      sameLocalDay(prev.createdAt, m.createdAt) &&
      Math.abs(Date.parse(m.createdAt) - Date.parse(prev.createdAt)) <= ALBUM_GAP_MS
    if (joins) run!.push(m)
    else runs.push([m])
  }
  return runs
}

// 날 구분선(lib/chat-layout.ts dayKey)과 같은 기준 — 브라우저 시각의 날. 묶음이 날 구분선을 넘지 않는다
const localDay = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }
const sameLocalDay = (a: string, b: string) => localDay(a) === localDay(b)

/** 그 글이 든 묶음 — 뷰어가 묶음 전체를 넘겨 보게 한다. 없으면 null */
export function albumRunOf<F extends AlbumFile, M extends AlbumMessage<F>>(
  messages: M[],
  messageId: string,
  isImage: (f: F) => boolean,
  authorKey?: (m: M) => string,
): M[] | null {
  return albumRuns(messages, isImage, authorKey).find((r) => r.some((m) => m.id === messageId)) ?? null
}

/**
 * 연달아 보낸 사진 글을 한 글로 합친다 — 채팅 목록(components/chat/message-list.tsx)과 업무 상세 스레드가 같이 쓴다.
 * 합친 글은 첫 글 그대로(id · 시각 — 사진이 더 붙어도 그리는 자리가 흔들리지 않는다)에 사진마다 실린 글(_messageId),
 * 묶인 글 id 전부(_album)를 단다. 보내는 중인 글의 쓴 사람은 "me" 라 지금 사람 id 로 맞춰 본다.
 */
export function mergeAlbumRuns<M extends AlbumMessage>(
  messages: M[],
  currentUserId?: string,
): (M & { _album?: string[] })[] {
  // 사진마다 _messageId 를 단다 — 파일 모양(F)은 부르는 쪽 것 그대로다(FileInfo 에 _messageId 칸이 있다)
  const runs = albumRuns<AlbumFile, M>(messages, isChatAlbumImage, (m) => (m.author.id === "me" && currentUserId ? currentUserId : m.author.id))
  return runs.map((run) =>
    run.length === 1
      ? run[0]
      : { ...run[0], files: run.flatMap((m) => (m.files ?? []).map((f) => ({ ...f, _messageId: m.id }))), _album: run.map((m) => m.id) },
  )
}
