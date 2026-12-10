// 회의록 한 건 → PDF. 양식은 회사 회의록 한글 서식(2024 IP디딤돌 미팅 회의록 · 정우창 결정 2026-12-10)의 표를 따른다:
//   「회 의 록」 제목 → 6칸 격자 표 [안건 | 과제명 · 작성자 | 일시 · 참석자명(직함생략) | 장소 · 참석인원 | 주요안건]
//   → 회의 내용 머리 · 본문 → 회의 결과 머리 · 본문(빨간 글) → 참석자 머리 · [소속 · 성명 · 서명] × 2 표.
// 서식에 없는 옴니스 칸(종류 · 기사화 여부 · 상대 기관)은 장소 줄 아래 두 줄로 더했다.
// 글꼴은 나눔스퀘어 ac 를 통째로 넣는다(assets/fonts — subset 은 한글을 빠뜨린다, lib/hr/interview-pack.ts). 시스템 글꼴에 기대지 않는다.
// 화면 · 서버 어디에도 기대지 않는 순수 함수다 — 재료는 lib/meeting-notes-view.ts, 응답은 app/api/meeting-notes/[noteId]/pdf.
import fontkit from "@pdf-lib/fontkit"
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib"
import { wrap, type PackFonts } from "@/lib/hr/interview-pack"

export type MeetingPdfFonts = PackFonts

export interface MeetingPdfInput {
  title: string
  /** 과제명 — 업무 스레드에서 쓴 회의록이면 그 업무 */
  project: string | null
  author: string
  /** "2026.12.09(수) 10:00~11:30" · "2026.12.09(수) 종일" (lib/meeting-note-format.ts meetingWhenLabel) */
  when: string
  place: string | null
  kindLabel: string
  /** 기사화 여부 — 값이 없으면(#348 전 · 미입력) 칸만 둔다 */
  pressLabel: string | null
  orgText: string | null
  /** 사내 사람(inside)의 소속은 회사 이름, 밖의 사람은 적어 둔 소속 */
  people: { name: string; affiliation: string | null; inside: boolean }[]
  agenda: { title: string; owner: string | null; notes: string[] }[]
  takeaways: string | null
}

const A4: [number, number] = [595.28, 841.89]
const TOP = 48
const BOTTOM = 40
/** 서식 표의 6칸 너비(한글 서식 렌더를 재서 515pt 에 맞춤) */
const COLS = [80, 89, 89, 96, 80, 81]
const TABLE_W = COLS.reduce((a, b) => a + b, 0)
const X0 = (A4[0] - TABLE_W) / 2

const INK = rgb(0, 0, 0)
const LINE = rgb(0.2, 0.2, 0.2)
const SHADE = rgb(0.9, 0.9, 0.9)
const RESULT = rgb(0.93, 0.11, 0.14)
const SIZE = 10
const LEAD = 15
const PAD_X = 6
const ROW_H = 24

interface Fonts {
  r: PDFFont
  b: PDFFont
  eb: PDFFont
}

interface Cell {
  /** 시작 칸(0~5) · 몇 칸 */
  col: number
  span: number
  text: string
  label?: boolean
  align?: "left" | "center" | "right"
}

/** "2026.12.09(수) 10:00~11:30" → "2026년 12월 9일(수) 10:00~11:30" — 서식의 일시 표기 */
export function koreanWhen(when: string): string {
  const m = /^(\d{4})\.(\d{2})\.(\d{2})\((.)\)(.*)$/.exec(when)
  return m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일(${m[4]})${m[5]}` : when
}

/** 회의 내용 본문 줄 — 서식처럼 「1. 안건」 아래 「  - 메모」. 담당이 있으면 안건 뒤 괄호 */
export function contentLines(agenda: MeetingPdfInput["agenda"]): { text: string; bold: boolean; indent: number }[] {
  const out: { text: string; bold: boolean; indent: number }[] = []
  agenda.forEach((a, i) => {
    if (i > 0) out.push({ text: "", bold: false, indent: 0 })
    out.push({ text: `${i + 1}. ${a.title}${a.owner ? ` (${a.owner})` : ""}`, bold: true, indent: 0 })
    for (const n of a.notes) out.push({ text: `- ${n}`, bold: false, indent: 1 })
  })
  return out
}

/** 회의 결과 본문 줄 — 참고할 점을 줄마다 「- 」 로. 이미 붙어 있으면 그대로 */
export function resultLines(takeaways: string | null): string[] {
  return (takeaways ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/^[-·•]/.test(l) ? l.replace(/^[·•]\s*/, "- ") : `- ${l}`))
}

/** 참석자 표의 줄 — 한 줄에 두 사람, 적어도 두 줄(서식의 빈 칸 모양) */
export function peopleRows(people: MeetingPdfInput["people"]): ([MeetingPdfInput["people"][number] | null, MeetingPdfInput["people"][number] | null])[] {
  const rows: ([MeetingPdfInput["people"][number] | null, MeetingPdfInput["people"][number] | null])[] = []
  // 서식처럼 왼쪽 칸을 먼저 위에서 아래로 채우고 나머지를 오른쪽에
  const n = Math.max(2, Math.ceil(people.length / 2))
  for (let i = 0; i < n; i++) rows.push([people[i] ?? null, people[n + i] ?? null])
  return rows
}

class Layout {
  doc: PDFDocument
  page!: PDFPage
  y = 0
  constructor(doc: PDFDocument, private f: Fonts) {
    this.doc = doc
    this.newPage()
  }
  newPage() {
    this.page = this.doc.addPage(A4)
    this.y = TOP
  }
  /** 남은 높이 */
  get room() {
    return A4[1] - BOTTOM - this.y
  }
  ensure(h: number) {
    if (h > this.room) this.newPage()
  }
  colX(c: number) {
    return X0 + COLS.slice(0, c).reduce((a, b) => a + b, 0)
  }
  spanW(c: number, span: number) {
    return COLS.slice(c, c + span).reduce((a, b) => a + b, 0)
  }
  box(x: number, top: number, w: number, h: number, shade: boolean) {
    this.page.drawRectangle({ x, y: A4[1] - top - h, width: w, height: h, borderColor: LINE, borderWidth: 0.6, color: shade ? SHADE : undefined })
  }
  text(s: string, x: number, top: number, font: PDFFont, size = SIZE, color = INK) {
    if (!s) return
    this.page.drawText(s, { x, y: A4[1] - top - size, font, size, color })
  }

  title(s: string) {
    const size = 26
    const w = this.f.eb.widthOfTextAtSize(s, size)
    this.text(s, (A4[0] - w) / 2, this.y, this.f.eb, size)
    this.y += size + 22
  }

  /** 격자 한 줄 — 칸마다 글을 너비에 맞춰 줄바꿈하고, 가장 긴 칸에 높이를 맞춘다 */
  row(cells: Cell[], minH = ROW_H) {
    const laid = cells.map((c) => {
      const font = c.label ? this.f.b : this.f.r
      const w = this.spanW(c.col, c.span) - PAD_X * 2
      const lines = wrap(font, SIZE, c.text, w).filter((l, i, a) => l || a.length === 1)
      return { c, font, w, lines }
    })
    const h = Math.max(minH, ...laid.map((l) => l.lines.length * LEAD + 9))
    this.ensure(h)
    for (const { c, font, w, lines } of laid) {
      const x = this.colX(c.col)
      this.box(x, this.y, this.spanW(c.col, c.span), h, !!c.label)
      const top = this.y + (h - lines.length * LEAD) / 2 + (LEAD - SIZE) / 2
      lines.forEach((ln, i) => {
        const lw = font.widthOfTextAtSize(ln, SIZE)
        const align = c.align ?? (c.label ? "center" : "left")
        const tx = align === "center" ? x + PAD_X + (w - lw) / 2 : align === "right" ? x + PAD_X + w - lw : x + PAD_X
        this.text(ln, tx, top + i * LEAD, font)
      })
    }
    this.y += h
  }

  /** 표 너비 전체를 쓰는 머리 줄(회의 내용 · 회의 결과 · 참석자) — 바로 아래 본문 두 줄과 떨어지지 않게 */
  head(label: string, keepWith = ROW_H + LEAD * 2) {
    this.ensure(ROW_H + keepWith)
    this.row([{ col: 0, span: 6, text: label, label: true }])
  }

  /** 본문 칸 — 쪽을 넘으면 칸을 나눠 이어 그린다. minH 는 서식의 빈 칸 높이 */
  flow(lines: { text: string; bold?: boolean; indent?: number }[], minH: number, color = INK) {
    const inner = TABLE_W - PAD_X * 2
    const out: { text: string; font: PDFFont; x: number }[] = []
    for (const l of lines) {
      const font = l.bold ? this.f.b : this.f.r
      const ind = (l.indent ?? 0) * 12
      const wrapped = l.text ? wrap(font, SIZE, l.text, inner - ind - (l.indent ? 8 : 0)) : [""]
      wrapped.forEach((w, i) => out.push({ text: w, font, x: X0 + PAD_X + ind + (i > 0 && l.indent ? 8 : 0) }))
    }
    const PAD_Y = 10
    let i = 0
    let need = Math.max(minH, out.length * LEAD + PAD_Y * 2)
    do {
      if (this.room < LEAD * 2 + PAD_Y * 2) this.newPage()
      const fit = Math.floor((this.room - PAD_Y * 2) / LEAD)
      const take = Math.min(fit, out.length - i)
      const h = Math.min(this.room, Math.max(need, take * LEAD + PAD_Y * 2))
      this.box(X0, this.y, TABLE_W, h, false)
      for (let k = 0; k < take; k++) this.text(out[i + k].text, out[i + k].x, this.y + PAD_Y + k * LEAD + (LEAD - SIZE) / 2, out[i + k].font, SIZE, color)
      i += take
      need -= h
      this.y += h
      if (i < out.length) this.newPage()
    } while (i < out.length)
  }
}

export async function buildMeetingPdf(m: MeetingPdfInput, fonts: MeetingPdfFonts, opts: { company?: string } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const [r, b, eb] = await Promise.all([
    doc.embedFont(fonts.regular, { subset: false }),
    doc.embedFont(fonts.bold, { subset: false }),
    doc.embedFont(fonts.extraBold, { subset: false }),
  ])
  doc.setTitle(`회의록 — ${m.title}`)
  doc.setCreator("Omnis")
  doc.setProducer("Omnis")
  const L = new Layout(doc, { r, b, eb })

  L.title("회 의 록")
  const lab = (col: number, text: string, span = 1): Cell => ({ col, span, text, label: true })
  const val = (col: number, text: string | null, span: number): Cell => ({ col, span, text: text ?? "" })
  L.row([lab(0, "안    건"), val(1, m.title, 5)])
  L.row([lab(0, "과 제 명"), val(1, m.project, 2), lab(3, "작 성 자"), val(4, m.author, 2)])
  L.row([lab(0, "일    시"), val(1, koreanWhen(m.when), 2), lab(3, "참석자명(직함생략)"), val(4, m.people.map((p) => p.name).join(", "), 2)])
  L.row([lab(0, "장    소"), val(1, m.place, 2), lab(3, "참석인원"), val(4, m.people.length ? `${m.people.length}명` : "", 2)])
  // 서식에 없는 옴니스 칸 — 종류 · 기사화 여부 · 상대 기관
  L.row([lab(0, "종    류"), val(1, m.kindLabel, 2), lab(3, "기사화 여부"), val(4, m.pressLabel ?? "", 2)])
  L.row([lab(0, "상대 기관"), val(1, m.orgText, 5)])
  L.row([lab(0, "주요안건"), val(1, m.agenda.map((a) => a.title).join(", "), 5)])

  L.head("회 의 내 용")
  L.flow(contentLines(m.agenda), 260)
  L.head("회 의 결 과")
  L.flow(resultLines(m.takeaways).map((text) => ({ text })), 70, RESULT)

  const rows = peopleRows(m.people)
  L.head("참 석 자", ROW_H * 2)
  L.row(
    ["소    속", "성    명", "서    명", "소    속", "성    명", "서    명"].map((t, i) => lab(i, t)),
    20,
  )
  const company = opts.company ?? ""
  for (const pair of rows) {
    const cells: Cell[] = []
    pair.forEach((p, side) => {
      const c = side * 3
      cells.push(val(c, p ? (p.inside ? company : (p.affiliation ?? "")) : "", 1), val(c + 1, p?.name ?? "", 1), { col: c + 2, span: 1, text: "(인)", align: "right" })
    })
    L.row(cells, 32)
  }
  return doc.save()
}

/** 내려받기 파일 이름 — "회의록_2026-12-09_제목.pdf". 파일 이름에 못 쓰는 글자는 뺀다 */
export function meetingPdfName(startsAtIso: string, title: string): string {
  const day = new Date(new Date(startsAtIso).getTime() + 9 * 3600_000).toISOString().slice(0, 10)
  const t = title.replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60)
  return `회의록_${day}_${t || "제목없음"}.pdf`
}
