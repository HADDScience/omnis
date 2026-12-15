// 분류 파이프라인 미디어 처리(B)의 규칙 — 순수(prisma · 파일 열기 없음). 시험: media-rules.test.ts.
// 여는 쪽은 ./media.ts. 설계: ~/work/omnis-reports/pipeline-261215/brief.md 의 B · 약속 기록.
//
// 글 하나에 붙은 첨부마다: 사진은 설명(File.description, 카톡 이식 · 앱 업로드와 같은 프롬프트 lib/photo-text.ts),
// 문서는 본문(File.extractedText). 이미 만든 것은 다시 만들지 않는다.
import { attachmentKind } from "@/lib/agent/attachments"
import type { CollectMode } from "./config"

export type MediaKind = "image" | "pdf" | "hwp" | "docx" | "sheet" | "text"

/** describeMedia 가 돌려주는 한 조각 — C(조각 나누기)가 글 본문 뒤에 붙인다 */
export interface MediaPart {
  /** 사진은 설명 글(종류 · 설명 · 사진 속 글자 · 용도 · 검색어), 문서는 본문. 비밀 값 · 주민번호 · 카드번호는 가린 뒤 */
  text: string
  kind: MediaKind
  fileId: string
  name: string
  /** 첨부에 캐시해 둔 것을 그대로 썼는가 */
  cached: boolean
}

export const MEDIA = {
  /** 글 하나에서 모델로 설명할 사진 수 — 카톡 「사진 30장」 묶음이 상한을 다 먹지 않게. 넘는 것은 이번에 건너뛴다(캐시된 것은 그대로 쓴다) */
  imagesPerMessage: 6,
  /** 이보다 큰 파일은 열지 않는다(옴니스 질문 첨부와 같은 20MB) */
  maxBytes: 20 * 1024 * 1024,
  /** 첨부에 캐시하는 본문 글자 수 */
  storeChars: 20_000,
  /** C 에 넘기는 파일 하나의 글자 수 — 옴니스 질문 첨부(ATTACH_TEXT_PER_FILE)와 같다 */
  partChars: 8_000,
  /** 사진 앞 · 뒤 대화 줄 수 — lib/photo-describe.ts 와 같다 */
  before: 6,
  after: 4,
} as const

/** 형식 — 워드(docx)는 옴니스 질문 첨부가 못 읽어 따로 가른다. 나머지(zip · 동영상 · ppt 등)는 null */
export function mediaKindOf(name: string, mimeType: string): MediaKind | null {
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  if (ext === "docx") return "docx"
  const k = attachmentKind(name, mimeType)
  return k === "other" ? null : k
}

export interface MediaFile {
  id: string
  name: string
  size: number
  mimeType: string
  description: string | null
  describedAt: Date | null
  extractedText: string | null
  extractedAt: Date | null
}

export type MediaStep =
  | { file: MediaFile; kind: MediaKind; do: "cached"; text: string }
  | { file: MediaFile; kind: MediaKind; do: "describe" | "extract" }
  | { file: MediaFile; kind: MediaKind | null; do: "skip"; why: string }

/**
 * 첨부 → 할 일. 캐시가 있으면 그대로, 없으면 사진은 설명 · 문서는 뽑기.
 * off 면 모델도 파일도 열지 않는다(캐시만). 사진 설명은 imagesPerMessage 개까지
 */
export function planMedia(files: readonly MediaFile[], mode: CollectMode): MediaStep[] {
  let images = 0
  return files.map((file): MediaStep => {
    const kind = mediaKindOf(file.name, file.mimeType)
    if (!kind) return { file, kind, do: "skip", why: "읽지 않는 형식" }
    if (kind === "image") {
      if (file.describedAt && file.description) return { file, kind, do: "cached", text: file.description }
      if (file.describedAt) return { file, kind, do: "skip", why: "설명 없음(이미 시도)" }
    } else if (file.extractedAt) {
      return file.extractedText ? { file, kind, do: "cached", text: file.extractedText } : { file, kind, do: "skip", why: "본문 없음(이미 시도)" }
    }
    if (mode === "off") return { file, kind, do: "skip", why: "off" }
    if (file.size > MEDIA.maxBytes) return { file, kind, do: "skip", why: "20MB 초과" }
    if (kind === "image") {
      if (images >= MEDIA.imagesPerMessage) return { file, kind, do: "skip", why: "사진 수 상한" }
      images++
      return { file, kind, do: "describe" }
    }
    return { file, kind, do: "extract" }
  })
}

/** 캐시에서 꺼낸 본문을 C 에 넘길 길이로. 자른 자리를 표시한다 */
export function clipPart(text: string, max: number = MEDIA.partChars): string {
  return text.length > max ? `${text.slice(0, max)}\n…(이하 ${text.length - max}자 생략)` : text
}

/** 카톡 사진 메시지 본문은 「Photo」 · 「N photos」 뿐이라 사진 맥락에서 뺀다 — lib/photo-describe.ts 와 같은 규칙 */
export function ownCaption(content: string): string {
  return /^(Photo|\d+ photos)$/.test(content.trim()) ? "" : ` ${content.slice(0, 300)}`
}
