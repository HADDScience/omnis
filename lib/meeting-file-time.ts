// 회의록 첨부 파일이 찍힌 시각 — 입력한 일시와 날짜가 어긋나면 시트(components/chat/meeting-note-sheet.tsx)가 알려 준다.
// 브라우저에서 부른다(prisma 없음). 시각은 모두 서울 벽시계(YYYY-MM-DD · HH:MM)로 돌려준다.
//
// 읽는 순서
//   1) 파일 이름 — Zoom 「GMTyyyyMMdd-HHmmss」 는 UTC, 그 밖의 yyyyMMdd_HHmmss · yyyy-MM-dd HH.mm.ss 꼴은 찍은 기기의 시각(서울로 본다)
//   2) 사진 EXIF DateTimeOriginal(JPEG) — OffsetTimeOriginal 이 있으면 그 시간대, 없으면 서울
//   File.lastModified 는 쓰지 않는다 — 내려받기 · 복사 · 메신저 전송 때 바뀐다.

export type FileTimeSource = "zoom" | "name" | "exif"

export interface FileTime {
  /** 서울 기준 YYYY-MM-DD */
  date: string
  /** 서울 기준 HH:MM */
  time: string
  source: FileTimeSource
}

const pad = (n: number) => String(n).padStart(2, "0")
const SEOUL_MS = 9 * 3600_000

/** 벽시계 값이 실제로 있는 날짜 · 시각인가(2월 30일 · 25시는 버린다). 2000~2099년만 */
function wall(y: number, mo: number, d: number, h: number, mi: number, s = 0): Date | null {
  if (y < 2000 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, s))
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t : null
}

/** UTC 기준 Date(벽시계를 UTC 칸에 담은 것) → 서울 날짜 · 시각. offsetMs 는 그 벽시계의 시간대(서울이면 +9h) */
function toSeoul(w: Date, offsetMs: number, source: FileTimeSource): FileTime {
  const s = new Date(w.getTime() - offsetMs + SEOUL_MS)
  return {
    date: `${s.getUTCFullYear()}-${pad(s.getUTCMonth() + 1)}-${pad(s.getUTCDate())}`,
    time: `${pad(s.getUTCHours())}:${pad(s.getUTCMinutes())}`,
    source,
  }
}

// Zoom 클라우드 · 로컬 녹화 — GMT20261208-020214_Recording_1920x1080.mp4
const ZOOM = /GMT(20\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/
// 카톡 KakaoTalk_20261208_110214123.jpg · 갤럭시 20261208_110214.mp4 · Screenshot_20261208-110214_Kakao.jpg · IMG_20261208_110214.jpg
const COMPACT = /(?<!\d)(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/
// 맥 「스크린샷 2026-12-08 오전 11.02.14」 · 「Screen Recording 2026-12-08 at 11.02.14 AM」 · 2026-12-08_11-02-14
const DASHED = /(?<!\d)(20\d{2})-(\d{2})-(\d{2})[ _T]*(?:(오전|오후|at)\s*)?(\d{1,2})[.:\-](\d{2})[.:\-](\d{2})(?:\s*(AM|PM))?/i

/** 파일 이름에서 찍은 시각. 못 읽으면 null */
export function fileNameTime(name: string): FileTime | null {
  const z = name.match(ZOOM)
  if (z) {
    const w = wall(+z[1], +z[2], +z[3], +z[4], +z[5], +z[6])
    return w ? toSeoul(w, 0, "zoom") : null
  }
  const c = name.match(COMPACT)
  if (c) {
    const w = wall(+c[1], +c[2], +c[3], +c[4], +c[5], +c[6])
    if (w) return toSeoul(w, SEOUL_MS, "name")
  }
  const d = name.match(DASHED)
  if (d) {
    let h = +d[5]
    const pm = d[4] === "오후" || d[8]?.toUpperCase() === "PM"
    const am = d[4] === "오전" || d[8]?.toUpperCase() === "AM"
    if ((pm || am) && (h < 1 || h > 12)) return null
    if (pm && h < 12) h += 12
    if (am && h === 12) h = 0
    const w = wall(+d[1], +d[2], +d[3], h, +d[6], +d[7])
    if (w) return toSeoul(w, SEOUL_MS, "name")
  }
  return null
}

/** "+09:00" · "-05:30" → ms. 모양이 다르면 null */
function offsetMs(s: string): number | null {
  const m = s.match(/^([+-])(\d{2}):(\d{2})$/)
  if (!m) return null
  return (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]) * 60_000
}

/**
 * JPEG 앞부분(바이트)에서 EXIF DateTimeOriginal(0x9003) — 「2026:12:08 11:02:14」.
 * OffsetTimeOriginal(0x9011) 이 있으면 그 시간대로, 없으면 서울 시각으로 본다. JPEG 이 아니거나 없으면 null.
 */
export function exifTime(bytes: Uint8Array): FileTime | null {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const len = bytes.byteLength
  if (len < 4 || v.getUint16(0) !== 0xffd8) return null
  let p = 2
  while (p + 4 <= len) {
    if (bytes[p] !== 0xff) return null
    const marker = bytes[p + 1]
    if (marker === 0xda || marker === 0xd9) return null // 화상 자료 시작 — EXIF 는 그 앞에만 있다
    const size = v.getUint16(p + 2)
    if (marker === 0xe1 && p + 10 <= len && String.fromCharCode(...bytes.subarray(p + 4, p + 10)) === "Exif\0\0") {
      return tiffTime(v, p + 10, Math.min(len, p + 2 + size))
    }
    p += 2 + size
  }
  return null
}

function tiffTime(v: DataView, base: number, end: number): FileTime | null {
  if (base + 8 > end) return null
  const order = v.getUint16(base)
  if (order !== 0x4949 && order !== 0x4d4d) return null
  const le = order === 0x4949
  const u16 = (o: number) => (o + 2 <= end ? v.getUint16(o, le) : -1)
  const u32 = (o: number) => (o + 4 <= end ? v.getUint32(o, le) : -1)
  const ascii = (entry: number) => {
    const count = u32(entry + 4)
    if (count < 1 || count > 64) return null
    const at = count <= 4 ? entry + 8 : base + u32(entry + 8)
    if (at < base || at + count > end) return null
    let s = ""
    for (let i = 0; i < count; i++) {
      const c = v.getUint8(at + i)
      if (c === 0) break
      s += String.fromCharCode(c)
    }
    return s
  }
  /** IFD 하나에서 tag 항목의 자리 */
  const find = (ifd: number, tag: number) => {
    const n = u16(ifd)
    if (n < 0 || n > 512) return -1
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12
      if (u16(e) === tag) return e
    }
    return -1
  }
  const ifd0 = base + u32(base + 4)
  if (ifd0 < base || ifd0 >= end) return null
  const exifPtr = find(ifd0, 0x8769)
  if (exifPtr < 0) return null
  const exif = base + u32(exifPtr + 8)
  if (exif < base || exif >= end) return null
  const dto = find(exif, 0x9003)
  if (dto < 0) return null
  const m = ascii(dto)?.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/)
  if (!m) return null
  const w = wall(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6])
  if (!w) return null
  const offEntry = find(exif, 0x9011)
  const off = offEntry >= 0 ? offsetMs(ascii(offEntry) ?? "") : null
  return toSeoul(w, off ?? SEOUL_MS, "exif")
}

/** EXIF 를 찾으려고 읽는 앞부분 크기 — APP1 은 64KB 를 넘지 않는다 */
export const EXIF_HEAD_BYTES = 128 * 1024

/** 브라우저 File → 찍은 시각. 이름이 먼저, 그다음 JPEG EXIF. lastModified 는 쓰지 않는다 */
export async function readFileTime(file: Pick<File, "name" | "type" | "slice">): Promise<FileTime | null> {
  const byName = fileNameTime(file.name)
  if (byName) return byName
  if (!/^image\/jpe?g$/i.test(file.type) && !/\.jpe?g$/i.test(file.name)) return null
  try {
    return exifTime(new Uint8Array(await file.slice(0, EXIF_HEAD_BYTES).arrayBuffer()))
  } catch {
    return null
  }
}

/** 첨부 종류 — 알림 글에 「첨부 녹화」 처럼 쓴다 */
export function attachKindLabel(name: string, type: string): string {
  if (type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(name)) return "녹화"
  if (type.startsWith("audio/") || /\.(m4a|mp3|wav|aac|ogg|amr|3gp)$/i.test(name)) return "녹음"
  if (type.startsWith("image/") || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(name)) return "사진"
  return "파일"
}

export interface StampedFile {
  name: string
  kindLabel: string
  time: FileTime | null
}

/**
 * 입력한 날짜와 다른 첨부 시각 — 첨부 순서로 처음 어긋난 것 하나. 날짜만 견준다(서울 기준, 종일이든 시각이 있든).
 * 첨부 중 하나라도 입력 날짜와 같으면 어긋남으로 보지 않는다(회의 전날 받은 자료를 붙인 경우).
 */
export function meetingTimeMismatch(files: StampedFile[], date: string): (StampedFile & { time: FileTime }) | null {
  const stamped = files.filter((f): f is StampedFile & { time: FileTime } => f.time !== null)
  if (!stamped.length || stamped.some((f) => f.time.date === date)) return null
  return stamped[0]
}

/** "첨부 녹화 2026.12.08 11:02" */
export function fileTimeLabel(f: { kindLabel: string; time: FileTime }): string {
  return `첨부 ${f.kindLabel} ${f.time.date.replaceAll("-", ".")} ${f.time.time}`
}
