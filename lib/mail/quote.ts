// 회신 본문에 붙은 인용 원문을 떼어 낸다 — 화면은 앞부분만 보이고 인용은 접어 둔다. 순수 함수. 시험: lib/mail/quote.test.ts

const TEXT_MARKERS: RegExp[] = [
  /^-{2,}\s*(original message|원본 메시지|원본 메일|forwarded message|전달된 메시지)\s*-{2,}\s*$/i,
  /^On .{4,200}wrote:\s*$/i,
  /^.{2,200}(작성|님이 작성|님의 메일)\s*:\s*$/,
  /^(From|보낸 사람|보낸사람)\s*:\s*.+$/i,
]

/** 텍스트 본문 → { body, quoted }. 표식이 없으면 끝에 붙은 > 인용 줄만 뗀다 */
export function splitQuotedText(text: string): { body: string; quoted: string } {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n")
  // 첫 줄이 표식인 메일(전달만 한 것)은 그대로 둔다 — 볼 것이 전부 인용이다
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i].trim()
    if (!TEXT_MARKERS.some((re) => re.test(l))) continue
    // 「보낸 사람:」 은 바로 아래 몇 줄에 날짜 · 받는 사람 머리가 이어질 때만 인용 머리로 본다
    if (/^(From|보낸 사람|보낸사람)\s*:/i.test(l)) {
      const next = lines.slice(i + 1, i + 5).join("\n")
      if (!/^(Sent|Date|보낸 날짜|날짜|To|받는 사람|받는사람)\s*:/im.test(next)) continue
    }
    const body = lines.slice(0, i).join("\n").trimEnd()
    if (!body.trim()) break
    return { body, quoted: lines.slice(i).join("\n").trim() }
  }
  // 끝의 > 인용 덩어리
  let j = lines.length
  while (j > 0 && (lines[j - 1].trim() === "" || lines[j - 1].startsWith(">"))) j--
  if (j < lines.length && lines.slice(j).some((l) => l.startsWith(">")) && lines.slice(0, j).join("").trim()) {
    return { body: lines.slice(0, j).join("\n").trimEnd(), quoted: lines.slice(j).join("\n").trim() }
  }
  return { body: (text ?? "").trimEnd(), quoted: "" }
}

const HTML_MARKERS: RegExp[] = [
  /<div[^>]+id=["']?(divRplyFwdMsg|appendonsend|mail-quote|original)/i,
  /<blockquote/i,
  /-{2,}\s*(Original Message|원본 메시지|원본 메일|Forwarded message)\s*-{2,}/i,
  /<div[^>]+class=["'][^"']*(gmail_quote|yahoo_quoted|quote)/i,
]

/** HTML 본문 → { body, quoted }. 가장 앞선 인용 표식에서 자른다. 앞이 비면 자르지 않는다 */
export function splitQuotedHtml(html: string): { body: string; quoted: string } {
  let cut = -1
  for (const re of HTML_MARKERS) {
    const m = re.exec(html)
    if (m && (cut < 0 || m.index < cut)) cut = m.index
  }
  if (cut <= 0) return { body: html, quoted: "" }
  const body = html.slice(0, cut)
  if (!body.replace(/<[^>]*>|&nbsp;|\s/g, "")) return { body: html, quoted: "" }
  return { body, quoted: html.slice(cut) }
}
