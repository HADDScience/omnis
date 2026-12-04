// 단계 A — 거르기(규칙, 모델 없음). 순수.
// 시스템 글 · 20자 미만 · 인사/이모티콘만 · 이미 근거로 쓴 글 · 지난 실행에서 본 글을 뺀다.

export interface ClassifyMsg {
  id: string
  at: Date
  author: string
  content: string
  /** 업무 글이면 업무 이름 */
  task: string | null
  room: { id: string; kind: string }
}

export type DropReason = "system" | "short" | "greeting" | "used" | "seen"

// 인사 · 대답 · 웃음 · 이모티콘 — 이것만 남은 글은 사실이 없다
const GREETING = /(안녕하세요|안녕하십니까|좋은\s*(아침|하루|주말|저녁)|감사합니다|감사드립니다|고맙습니다|수고\s*(하셨습니다|하세요|많으셨습니다|많으십니다)|고생\s*(하셨습니다|많으셨습니다)|확인\s*(했습니다|하였습니다|했어요|부탁드립니다)|알겠습니다|넵|네네|네|예|옙|ㅋ+|ㅎ+|ㅠ+|ㅜ+|오케이|ok|okay|좋습니다|좋아요|축하(드립니다|합니다|해요)?|이모티콘|사진|동영상)/gi
const NON_TEXT = /[\s\p{P}\p{S}\p{Extended_Pictographic}‍️]/gu

/** 남길 글의 글자 수(공백 · 문장부호 · 이모지 빼고) */
export const textLength = (s: string) => s.replace(NON_TEXT, "").length

export function dropReason(
  m: ClassifyMsg,
  /** keepShort — 앞 글 맥락이 있을 때(글마다 처리, C2) 짧은 대답 · 인사만 남은 글도 거르지 않는다(「공지 + 참석한다는 대답」) */
  opts: { minChars: number; used: ReadonlySet<string>; seen: ReadonlySet<string>; keepShort?: boolean }
): DropReason | null {
  const c = m.content.normalize("NFC")
  if (c.startsWith("__")) return "system"
  if (opts.seen.has(m.id)) return "seen"
  if (opts.used.has(m.id)) return "used"
  // 링크만 있는 글도 짧은 글로 본다 — 주소 글자는 사실이 아니다(링크 내용은 읽지 않는다)
  if (opts.keepShort) return textLength(c) > 0 ? null : "short"
  if (textLength(c.replace(/https?:\/\/\S+/g, "")) < opts.minChars) return "short"
  if (textLength(c.replace(GREETING, "")) < 8) return "greeting"
  return null
}

export function stageA(msgs: readonly ClassifyMsg[], opts: { minChars: number; used: ReadonlySet<string>; seen: ReadonlySet<string>; keepShort?: boolean }) {
  const kept: ClassifyMsg[] = []
  const dropped: Record<DropReason, number> = { system: 0, short: 0, greeting: 0, used: 0, seen: 0 }
  for (const m of msgs) {
    const why = dropReason(m, opts)
    if (why) dropped[why]++
    else kept.push(m)
  }
  return { kept, dropped }
}

const kstDay = (d: Date) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10)

/** 방 · 한국 날짜별로 묶고, 묶음마다 batchSize 개씩 자른다(시간 순) */
export function batches(msgs: readonly ClassifyMsg[], batchSize: number): ClassifyMsg[][] {
  const groups = new Map<string, ClassifyMsg[]>()
  for (const m of [...msgs].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const k = `${m.room.id}|${kstDay(m.at)}`
    const g = groups.get(k)
    if (g) g.push(m)
    else groups.set(k, [m])
  }
  const out: ClassifyMsg[][] = []
  for (const g of groups.values()) for (let i = 0; i < g.length; i += batchSize) out.push(g.slice(i, i + batchSize))
  return out
}
