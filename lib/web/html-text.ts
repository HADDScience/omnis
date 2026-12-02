// HTML → 읽을 글. 의존성 없이 정규식으로 — 본문 글 · 제목 · 링크(주소)만 남긴다. 순수 함수(시험: lib/web/html-text.test.ts).

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", middot: "·", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™", times: "×", bull: "•" }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

const BLOCK = /<\/?(p|div|section|article|header|footer|main|aside|nav|ul|ol|li|tr|table|thead|tbody|h[1-6]|dl|dt|dd|blockquote|pre|address|figure|figcaption|form|fieldset)\b[^>]*>/gi

export function htmlToText(html: string, base?: URL): { title: string; text: string } {
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleM ? decodeEntities(titleM[1].replace(/\s+/g, " ").trim()) : ""
  let s = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|canvas|head)\b[\s\S]*?<\/\1\s*>/gi, " ")
  // 링크는 글 뒤에 주소를 붙인다(같은 주소 · 앵커 · javascript: 는 뺀다)
  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, inner: string) => {
    const label = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
    if (/^(#|javascript:|mailto:|tel:)/i.test(href)) return ` ${label} `
    let abs = href
    try {
      abs = base ? new URL(decodeEntities(href), base).toString() : decodeEntities(href)
    } catch {
      /* 그대로 */
    }
    return label && label !== abs ? ` ${label} (${abs}) ` : ` ${abs} `
  })
  s = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(BLOCK, "\n")
    .replace(/<img\b[^>]*alt=["']([^"']+)["'][^>]*>/gi, " [그림: $1] ")
    .replace(/<[^>]+>/g, " ")
  s = decodeEntities(s)
  const lines = s
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").replace(/\s*\|\s*$/, "").trim())
    .filter((l) => l && l !== "|")
  // 같은 줄이 연달아 되풀이되면(메뉴 등) 하나만
  const out: string[] = []
  for (const l of lines) if (out[out.length - 1] !== l) out.push(l)
  return { title, text: out.join("\n") }
}
