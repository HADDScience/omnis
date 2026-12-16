// 메일 이미지 — 본문 안 이미지(cid)는 본문 자리에, 이미지 첨부는 썸네일 격자로, 같은 파일은 한 번만.
// 가져올 때(sync) 첨부마다 cid · 내용 해시(sum)를 남기고, 스레드를 열 때 본문의 cid: 를 첨부 주소로 바꾼다. 서버 · 화면이 같이 쓴다.

/** 저장하는 첨부 한 줄. cid · sum 이 없으면 예전 형식(다시 읽어 고친다) */
export interface StoredAttachment {
  index: number
  filename: string
  size: number
  contentType: string
  /** Content-ID(꺾쇠 없이) — 본문이 cid: 로 부르는 이름 */
  cid?: string | null
  /** 내용 해시(md5) — 같은 파일을 한 번만 보이는 데 쓴다 */
  sum?: string | null
}

/** mailparser 의 첨부 → 저장할 줄 */
export function attachmentMeta(list: { filename?: string; size: number; contentType: string; cid?: string; checksum?: string }[]): StoredAttachment[] {
  return list.map((a, index) => ({
    index,
    filename: a.filename ?? `첨부 ${index + 1}`,
    size: a.size,
    contentType: a.contentType,
    cid: a.cid || null,
    sum: a.checksum || null,
  }))
}

/** 예전 형식(cid · sum 을 남기기 전에 가져온 줄) — 원문을 다시 읽어 고친다 */
export function needsReparse(list: StoredAttachment[]): boolean {
  return list.some((a) => !("sum" in a))
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i

/** 썸네일로 보일 이미지 첨부인가 — 형식이 image/* 이거나 이름이 이미지(형식을 octet-stream 으로 보내는 메일이 있다). SVG 는 빼고 칩으로 */
export function isImageAttachment(a: { filename: string; contentType: string }): boolean {
  const t = a.contentType.toLowerCase()
  if (t.includes("svg")) return false
  return t.startsWith("image/") || IMAGE_EXT.test(a.filename)
}

/** 같은 파일인지 가르는 열쇠 — 해시가 없으면(예전 줄) 이름 · 크기 · 형식 */
const keyOf = (a: StoredAttachment) => a.sum || `${a.filename}|${a.size}|${a.contentType}`

const CID = /\bcid:([^'"\s>]{1,256})/gi

/**
 * 본문 HTML 의 cid: 를 첨부 주소로 바꾸고, 보여 줄 첨부를 고른다.
 * - 본문이 부른 이미지(cid)는 본문 자리에만 — 첨부 목록에서 뺀다. 같은 내용의 다른 사본(전달 메일이 원 메일 이미지를 다시 붙인 것)도 뺀다
 * - 남은 것은 같은 파일을 한 번만
 */
export function resolveInlineImages(
  html: string | null,
  htmlQuoted: string | null,
  attachments: StoredAttachment[],
  urlOf: (index: number) => string,
): { html: string | null; htmlQuoted: string | null; attachments: StoredAttachment[] } {
  const byCid = new Map<string, StoredAttachment>()
  for (const a of attachments) if (a.cid && isImageAttachment(a)) byCid.set(a.cid.toLowerCase(), a)
  const used = new Set<number>()
  const swap = (h: string | null) =>
    h &&
    h.replace(CID, (m, raw: string) => {
      let cid = raw
      try {
        cid = decodeURIComponent(raw)
      } catch {}
      const a = byCid.get(cid.toLowerCase())
      if (!a) return m
      used.add(a.index)
      return urlOf(a.index)
    })
  const out = { html: swap(html), htmlQuoted: swap(htmlQuoted) }
  const inBody = new Set(attachments.filter((a) => used.has(a.index)).map(keyOf))
  const seen = new Set<string>()
  const shown = attachments.filter((a) => {
    const k = keyOf(a)
    if (used.has(a.index) || inBody.has(k) || seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { ...out, attachments: shown }
}

/** 남은 cid: 이미지(첨부를 찾지 못한 것)는 깨진 그림 대신 지운다 */
export function dropDeadCid(html: string | null): string | null {
  return html && html.replace(/<img\b[^>]*\bsrc=(["'])cid:[^"']*\1[^>]*>/gi, "")
}
