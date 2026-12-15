// 분류 파이프라인 미디어 처리(B) — 글 하나에 붙은 사진은 설명으로, 문서는 본문으로 바꿔 C(조각 나누기)에 넘긴다.
// 약속: describeMedia(messageId) → MediaPart[](text · kind 에 fileId · name · cached 를 더함). brief.md 「약속 기록」.
//
// 사진 설명은 카톡 이식 · 앱 업로드와 같은 프롬프트(lib/photo-text.ts)와 같은 모델 길(lib/photo-describe.ts photoModelText),
// 결과는 File.description 에 캐시한다. 문서 본문은 File.extractedText 에 캐시한다. 캐시가 있으면 모델도 파일도 열지 않는다.
//
// 스위치(OMNIS_COLLECT): off — 캐시만 읽는다 · dry — 만들되 첨부에 쓰지 않는다(사용량만 남는다) · on — 만들어 캐시한다.
// 비용은 글분류 시스템 몫(feature classify.collect, userId 없음) — 월 상한 판정은 부르는 쪽(collectMessage)이 먼저 한다.
import JSZip from "jszip"
import { prisma } from "@/lib/db"
import { flag } from "@/lib/flags"
import { COLLECT_FEATURE } from "@/lib/ai-budget-rules"
import { readAttachment } from "@/lib/agent/attachments-server"
import { prepareAttachmentText } from "@/lib/agent/attachments"
import { docxXmlToText } from "@/lib/nas-read-text"
import { openFileObject } from "@/lib/file-object"
import { photoModelText, readPhotoJpeg } from "@/lib/photo-describe"
import { parsePhotoDescription, photoIndexText, type PhotoContext } from "@/lib/photo-text"
import { collectMode, type CollectMode } from "./config"
import { clipPart, MEDIA, ownCaption, planMedia, type MediaFile, type MediaKind, type MediaPart, type MediaStep } from "./media-rules"

export type { MediaPart, MediaKind } from "./media-rules"

const FILE_SELECT = {
  id: true, name: true, path: true, size: true, mimeType: true,
  description: true, describedAt: true, extractedText: true, extractedAt: true,
} as const

type FileRow = MediaFile & { path: string }

/** 한 첨부를 처리한 기록 — 실행 기록(dry 실측)에 남긴다. 본문은 넣지 않는다 */
export interface MediaTrace {
  fileId: string
  kind: MediaKind | null
  step: MediaStep["do"]
  why?: string
  chars: number
  costKrw?: number
  ms: number
}

export interface MediaRun {
  parts: MediaPart[]
  trace: MediaTrace[]
}

export interface MediaDeps {
  mode?: CollectMode
  /** 시험용 — 사진 하나 → 모델 출력 글 */
  describe?: (file: FileRow, ctx: PhotoContext) => Promise<{ text: string; describedBy: string; costKrw: number }>
  /** 시험용 — 문서 하나 → 본문 */
  extract?: (file: FileRow, kind: Exclude<MediaKind, "image">) => Promise<{ raw: string; by: string }>
}

const kst = (d: Date) => d.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)

/** 사진 맥락 — 같은 방 앞 6 · 뒤 4 와 이 글, 붙은 업무. lib/photo-describe.ts photoContextFor 와 같은 모양(방 종류는 부르는 쪽이 이미 걸렀다) */
async function photoContext(messageId: string): Promise<PhotoContext | null> {
  const m = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    select: { roomId: true, createdAt: true, content: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } }, task: { select: { name: true } } },
  })
  if (!m) return null
  const select = { createdAt: true, content: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } } } as const
  const [before, after] = await Promise.all([
    prisma.chatMessage.findMany({ where: { roomId: m.roomId, createdAt: { lt: m.createdAt }, deletedAt: null }, orderBy: { createdAt: "desc" }, take: MEDIA.before, select }),
    prisma.chatMessage.findMany({ where: { roomId: m.roomId, createdAt: { gt: m.createdAt }, deletedAt: null }, orderBy: { createdAt: "asc" }, take: MEDIA.after, select }),
  ])
  const who = (x: { author: { name: string }; externalSpeaker: { name: string } | null }) => x.externalSpeaker?.name ?? x.author.name
  const line = (x: (typeof before)[number]) => `[${kst(x.createdAt)}] ${who(x)}: ${x.content.slice(0, 300)}`
  return {
    task: m.task?.name ?? null,
    lines: [...before.reverse().map(line), `[${kst(m.createdAt)}] ${who(m)}:${ownCaption(m.content)} <<이 사진>>`, ...after.map(line)],
  }
}

async function defaultDescribe(file: FileRow, ctx: PhotoContext) {
  return photoModelText(await readPhotoJpeg(file), ctx, { feature: COLLECT_FEATURE })
}

async function defaultExtract(file: FileRow, kind: Exclude<MediaKind, "image">): Promise<{ raw: string; by: string }> {
  if (kind === "docx") {
    const obj = await openFileObject(file)
    const chunks: Buffer[] = []
    for await (const c of obj.body) chunks.push(Buffer.from(c))
    const doc = (await JSZip.loadAsync(Buffer.concat(chunks))).file("word/document.xml")
    return { raw: doc ? docxXmlToText(await doc.async("string")) : "", by: "docx" }
  }
  const r = await readAttachment(file)
  if (r.kind === "image") return { raw: "", by: "skip:형식" }
  // 열지 못한 것(NAS 연결 · 깨진 파일)은 캐시하지 않고 던진다 — 다음에 다시 시도한다
  if (r.raw === null) throw new Error("첨부를 열지 못함")
  return { raw: r.raw, by: kind }
}

/**
 * 글 하나의 첨부 → 조각 + 처리 기록. 첨부가 없으면 빈 배열.
 * 한 첨부가 실패해도 나머지는 계속한다(실패한 것은 캐시하지 않아 다음에 다시 시도).
 */
export async function describeMediaRun(messageId: string, deps: MediaDeps = {}): Promise<MediaRun> {
  const mode = deps.mode ?? collectMode(await flag("OMNIS_COLLECT"))
  const files: FileRow[] = await prisma.file.findMany({ where: { messageId }, orderBy: { createdAt: "asc" }, select: FILE_SELECT })
  if (files.length === 0) return { parts: [], trace: [] }
  const write = mode === "on"
  const describe = deps.describe ?? defaultDescribe
  const extract = deps.extract ?? defaultExtract
  const parts: MediaPart[] = []
  const trace: MediaTrace[] = []
  let ctx: PhotoContext | null | undefined

  for (const step of planMedia(files, mode)) {
    const file = step.file as FileRow
    const t0 = Date.now()
    const done = (s: Omit<MediaTrace, "fileId" | "kind" | "ms">) => trace.push({ fileId: file.id, kind: step.kind, ms: Date.now() - t0, ...s })
    if (step.do === "skip") {
      done({ step: "skip", why: step.why, chars: 0 })
      continue
    }
    if (step.do === "cached") {
      parts.push({ text: clipPart(step.text), kind: step.kind, fileId: file.id, name: file.name, cached: true })
      done({ step: "cached", chars: step.text.length })
      continue
    }
    try {
      if (step.do === "describe") {
        if (ctx === undefined) ctx = await photoContext(messageId)
        if (!ctx) {
          done({ step: "skip", why: "글 없음", chars: 0 })
          continue
        }
        const r = await describe(file, ctx)
        const parsed = parsePhotoDescription(r.text)
        // 해석이 안 되면 캐시하지 않는다 — 앱 업로드와 같다(describedAt 이 빈 채로 남아 다음에 다시)
        if (!parsed) {
          done({ step: "skip", why: "설명을 읽지 못함", chars: 0, costKrw: r.costKrw })
          continue
        }
        const text = photoIndexText(parsed)
        if (write) await prisma.file.update({ where: { id: file.id }, data: { description: text, describedAt: new Date(), describedBy: r.describedBy } })
        parts.push({ text: clipPart(text), kind: "image", fileId: file.id, name: file.name, cached: false })
        done({ step: "describe", chars: text.length, costKrw: r.costKrw })
      } else {
        const kind = step.kind as Exclude<MediaKind, "image">
        const r = await extract(file, kind)
        const text = prepareAttachmentText(r.raw, MEDIA.storeChars).text
        if (write) await prisma.file.update({ where: { id: file.id }, data: { extractedText: text, extractedAt: new Date(), extractedBy: text ? r.by : r.by.startsWith("skip:") ? r.by : "skip:빈 본문" } })
        if (text) parts.push({ text: clipPart(text), kind, fileId: file.id, name: file.name, cached: false })
        done({ step: "extract", chars: text.length, ...(text ? {} : { why: r.by.startsWith("skip:") ? r.by.slice(5) : "빈 본문" }) })
      }
    } catch (err) {
      console.error("[collect] 미디어 처리 실패", { messageId, fileId: file.id, err })
      done({ step: "skip", why: "오류", chars: 0 })
    }
  }
  return { parts, trace }
}

/** 약속한 진입 함수 — C 가 조각 나누기 입력에 붙인다 */
export async function describeMedia(messageId: string, deps: MediaDeps = {}): Promise<MediaPart[]> {
  return (await describeMediaRun(messageId, deps)).parts
}
