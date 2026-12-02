// NAS 파일 내용 읽기의 순수 규칙 — 형식 가르기 · docx 본문 · 자르기 · 비밀 가리기. NAS · DB 를 부르지 않는다.
// 시험: lib/nas-read-text.test.ts. 파일을 여는 쪽은 lib/nas-read.ts
import { attachmentKind } from "@/lib/agent/attachments"
import { findSecretsInText, redactSecrets } from "@/lib/agent/secrets"

/** 이보다 큰 파일은 열지 않는다 — 옴니스 질문 첨부와 같은 상한(lib/agent/attachments.ts ATTACH_READ_MAX_BYTES) */
export const NAS_READ_MAX_BYTES = 20 * 1024 * 1024
/** 한 번에 돌려주는 글자 수. 더 있으면 from 으로 이어 읽는다 */
export const NAS_READ_CHARS = 20_000

/**
 * 읽는 방식.
 * hwp — 한글(HWP · HWPX) 본문 읽기는 다른 작업(#297 feat/hwp-read, rhwp)이 맡는다. 그것이 들어오면 lib/nas-read.ts 의
 * 「hwp」 자리에서 그 읽기 함수를 부른다. 그 전에는 내려받기 · 첨부 잇기를 안내한다
 */
export type NasReadKind = "text" | "pdf" | "sheet" | "docx" | "hwp" | "image" | "other"

export function nasReadKind(name: string): NasReadKind {
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  if (ext === "docx") return "docx"
  if (ext === "hwp" || ext === "hwpx") return "hwp"
  const k = attachmentKind(name, "")
  return k
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()] ?? _,
  )

/** word/document.xml → 글. 문단(w:p)은 줄, 탭(w:tab)은 탭, 줄바꿈(w:br)은 줄. 표 칸은 문단이라 줄로 나온다 */
export function docxXmlToText(xml: string): string {
  const body = xml
    .replace(/[\r\n\t]/g, "") // XML 소스의 줄바꿈 · 들여쓰기는 글이 아니다(w:t 안의 공백은 아래에서 그대로 남는다)
    .replace(/<w:tab\b[^>]*\/>/g, "\t")
    .replace(/<w:br\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g, (_, t: string) => `\u0001${t}\u0002`)
  // w:t 안의 글만 남긴다
  const out: string[] = []
  const re = /\u0001([\s\S]*?)\u0002|(\n|\t)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) out.push(m[1] !== undefined ? decodeEntities(m[1]) : m[2])
  return out.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
}

export interface Clipped {
  text: string
  /** 전체 글자 수(가리기 뒤) */
  total: number
  from: number
  to: number
  redacted: number
}

/** 비밀 값을 먼저 가리고(자른 뒤 가리면 잘린 꼬리의 값이 남는다) from 부터 NAS_READ_CHARS 만큼 */
export function clipNasText(raw: string, from = 0, size = NAS_READ_CHARS): Clipped {
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/\u0000/g, "").replace(/\n{3,}/g, "\n\n").trim()
  const redacted = findSecretsInText(normalized).length
  const safe = redacted ? redactSecrets(normalized) : normalized
  const start = Math.min(Math.max(0, Math.floor(from)), safe.length)
  const end = Math.min(safe.length, start + size)
  return { text: safe.slice(start, end), total: safe.length, from: start, to: end, redacted }
}

/** 돌려줄 글의 머리 — 어디까지 읽었고 더 있는지 */
export function clipHeader(path: string, sizeBytes: number | null, c: Clipped, kindLabel: string): string {
  const kb = sizeBytes === null ? "" : ` · ${sizeBytes >= 1024 * 1024 ? `${(sizeBytes / 1024 / 1024).toFixed(1)}MB` : `${Math.round(sizeBytes / 1024)}KB`}`
  const range = c.total === 0 ? "글 없음" : c.from === 0 && c.to === c.total ? `${c.total.toLocaleString("ko-KR")}자 전부` : `${(c.from + 1).toLocaleString("ko-KR")}~${c.to.toLocaleString("ko-KR")}자 / ${c.total.toLocaleString("ko-KR")}자`
  const more = c.to < c.total ? ` — 이어 읽으려면 from=${c.to}` : ""
  const secret = c.redacted ? ` · 비밀 값 ${c.redacted}개 가림` : ""
  return `# ${path.normalize("NFC")}${kb} · ${kindLabel} · ${range}${secret}${more}`
}
