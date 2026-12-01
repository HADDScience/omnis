// NAS 이름 색인의 순수 규칙 — 찾기 말 다듬기 · 이름 비교 · 경로 관계. DB · NAS 를 부르지 않는다.
// 시험: lib/nas-index-rules.test.ts. 쓰는 곳: lib/nas-index.ts

/** 찾기용 이름 — 맥이 만든 NFD 이름과 붙여넣은 NFC 이름을 같게, 대소문자 무시 */
export function nameKeyOf(name: string): string {
  return name.normalize("NFC").toLowerCase()
}

/**
 * 찾기 말 → 낱말들. 띄어 쓴 낱말은 모두 이름에 들어 있어야 한다(AND).
 * 따옴표로 묶은 말은 한 덩어리. 한 글자 낱말은 버린다(「의」 「및」 처럼 거의 모든 이름에 걸린다) — 다만 낱말이 그것뿐이면 남긴다.
 */
export function queryTerms(query: string): string[] {
  const q = query.normalize("NFC").toLowerCase().trim()
  if (!q) return []
  const terms: string[] = []
  const re = /"([^"]+)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(q))) terms.push((m[1] ?? m[2]).trim())
  const long = terms.filter((t) => [...t].length >= 2)
  return [...new Set(long.length > 0 ? long : terms)].filter(Boolean)
}

export function nameMatches(nameKey: string, terms: string[]): boolean {
  return terms.length > 0 && terms.every((t) => nameKey.includes(t))
}

/** 부모 폴더 경로. 공유폴더 뿌리(/HADD Science)의 부모는 빈 문자열 */
export function parentOf(path: string): string {
  const i = path.replace(/\/+$/, "").lastIndexOf("/")
  return i <= 0 ? "" : path.slice(0, i)
}

/** path 가 root 자신이거나 그 아래인가 — 이름 비교는 NFC 로(NAS 는 같은 폴더를 두 모양으로 돌려주기도 한다) */
export function isUnder(path: string, root: string): boolean {
  const p = path.normalize("NFC")
  const r = root.normalize("NFC").replace(/\/+$/, "")
  return p === r || p.startsWith(r + "/")
}

/**
 * 폴더를 다시 열었을 때 색인에서 지울 자식 — 예전에 있었는데 이번 목록에 없는 경로.
 * 이름 모양(NFC · NFD)만 다른 것은 같은 것으로 본다
 */
export function vanishedChildren(before: string[], now: string[]): string[] {
  const keep = new Set(now.map((p) => p.normalize("NFC")))
  return before.filter((p) => !keep.has(p.normalize("NFC")))
}

/** 찾은 결과 한 줄 */
export function hitLine(h: { path: string; isDir: boolean; size: bigint | number | null; modifiedAt: Date | null }): string {
  const n = h.size === null ? null : Number(h.size)
  const size = h.isDir || n === null ? "" : ` · ${n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.round(n / 1024)}KB`}`
  const day = h.modifiedAt ? ` · ${h.modifiedAt.toISOString().slice(0, 10)}` : ""
  return `- ${h.isDir ? "📁 " : ""}${h.path.normalize("NFC")}${h.isDir ? "/" : ""}${size}${day}`
}
