// 글 시각 · 상대 날짜 풀기 — 순수. 「내일 저녁」 같은 말을 글 시각(KST) 기준 실제 날짜로 풀어 질의 · Jev state 에 같이 넣는다.
// 근거: retrieve-improve.md 9-3(저녁 사례 — 질의에 글 날짜를 넣고 카드에 첫 글 본문을 넣으면 0.704 → 0.763, 1위).

const KST_MS = 9 * 3600_000
const DAY_MS = 86_400_000
const DOW = ["일", "월", "화", "수", "목", "금", "토"] as const

/** KST 달력의 날 — UTC 자정으로 둔 Date(요일 · 날짜 계산용) */
const kstDay = (at: Date) => {
  const k = new Date(at.getTime() + KST_MS)
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate()))
}
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS)
const md = (d: Date) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${DOW[d.getUTCDay()]})`
/** 그 주 월요일 */
const monday = (d: Date) => addDays(d, -((d.getUTCDay() + 6) % 7))
const dowIndex = (c: string) => DOW.indexOf(c as (typeof DOW)[number])

/** 「2026-12-15(월) 10:43」 — 글 시각(KST) */
export function kstStamp(at: Date): string {
  const k = new Date(at.getTime() + KST_MS)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${k.getUTCFullYear()}-${p(k.getUTCMonth() + 1)}-${p(k.getUTCDate())}(${DOW[k.getUTCDay()]}) ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`
}

const DAY_WORDS: [RegExp, number, string][] = [
  [/그저께|그제/, -2, "그제"],
  [/어제/, -1, "어제"],
  [/오늘/, 0, "오늘"],
  [/내일/, 1, "내일"],
  [/모레/, 2, "모레"],
  [/글피/, 3, "글피"],
]

/** 주 이름 → 몇 주 뒤(이번 주 0). 「담주」 「차주」 「다다음 주」 「지난주」 「저번 주」 */
function weekShift(w: string): number {
  const s = w.replace(/\s/g, "")
  if (/^다다음주/.test(s)) return 2
  if (/^(다음주|담주|차주|오는주)/.test(s)) return 1
  if (/^(지난주|저번주|전주)/.test(s)) return -1
  return 0
}

const WEEK = "(다다음\\s?주|다음\\s?주|담주|차주|오는\\s?주|지난\\s?주|저번\\s?주|이번\\s?주|금주)"

/**
 * 글 안의 상대 날짜를 글 시각 기준 실제 날짜로 — 「내일 = 12/16(화)」 · 「다음 주 금요일 = 12/26(금)」.
 * 같은 말은 한 번만, 글에 나온 차례대로. 요일만 있는 말(「금요일」)은 오늘부터 다가오는 그 요일(오늘이면 오늘).
 * 숫자 날짜(12/16 · 16일)는 이미 날짜라 풀지 않는다
 */
export function resolveRelative(text: string, at: Date): string[] {
  const today = kstDay(at)
  const hits: { pos: number; line: string }[] = []
  const seen = new Set<string>()
  const add = (pos: number, key: string, line: string) => {
    if (seen.has(key)) return
    seen.add(key)
    hits.push({ pos, line })
  }
  // 주 + 요일 — 「다음 주 금요일」 「이번주 수욜」
  const weekDay = new RegExp(`${WEEK}\\s?([월화수목금토일])(?:요일|욜)`, "g")
  const used: [number, number][] = []
  for (const m of text.matchAll(weekDay)) {
    const d = addDays(monday(today), weekShift(m[1]) * 7 + ((dowIndex(m[2]) + 6) % 7))
    used.push([m.index!, m.index! + m[0].length])
    add(m.index!, m[0].replace(/\s+/g, " "), `${m[0].replace(/\s+/g, " ")} = ${md(d)}`)
  }
  const inUsed = (i: number) => used.some(([a, b]) => i >= a && i < b)
  // 주말 — 「이번 주말」 「다음 주말」
  for (const m of text.matchAll(new RegExp(`${WEEK}말`, "g"))) {
    if (inUsed(m.index!)) continue
    const sat = addDays(monday(today), weekShift(m[1]) * 7 + 5)
    used.push([m.index!, m.index! + m[0].length])
    add(m.index!, m[0], `${m[0].replace(/\s+/g, " ")} = ${md(sat)}~${md(addDays(sat, 1))}`)
  }
  // 주만 — 「다음 주에」 → 그 주 월~일
  for (const m of text.matchAll(new RegExp(WEEK, "g"))) {
    if (inUsed(m.index!)) continue
    const mon = addDays(monday(today), weekShift(m[1]) * 7)
    add(m.index!, m[1].replace(/\s+/g, " "), `${m[1].replace(/\s+/g, " ")} = ${md(mon)}~${md(addDays(mon, 6))}`)
  }
  // 요일만 — 「금요일에」
  for (const m of text.matchAll(/([월화수목금토일])(?:요일|욜)/g)) {
    if (inUsed(m.index!)) continue
    const ahead = (dowIndex(m[1]) - today.getUTCDay() + 7) % 7
    add(m.index!, m[0], `${m[0]} = ${md(addDays(today, ahead))}`)
  }
  // 하루 말 — 오늘 · 내일 · 모레 …
  for (const [re, n, key] of DAY_WORDS) {
    const m = new RegExp(re.source).exec(text)
    if (m) add(m.index, key, `${key} = ${md(addDays(today, n))}`)
  }
  return hits.sort((a, b) => a.pos - b.pos).map((h) => h.line)
}

/** 질의 · Jev state 에 넣는 한 줄 — 「2026-12-15(월) 10:43 KST · 내일 = 12/16(화)」 */
export function dateLine(at: Date, text: string): string {
  return [`${kstStamp(at)} KST`, ...resolveRelative(text, at)].join(" · ")
}

/** KST 날짜 「2026-12-15」 — 같은 날 묶기 */
export const kstDate = (at: Date) => kstStamp(at).slice(0, 10)
