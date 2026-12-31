import type { InternScope } from "@/lib/access/principal"
import { weeklyFormOf, weeklyFormText } from "@/lib/weekly-report-format"
import { createHash } from "crypto"
import { prisma } from "@/lib/db"
import { PUBLIC_MESSAGE_WHERE } from "@/lib/chat-rooms"
import { embedTexts } from "@/lib/ai"
import { migrateContent, type Section } from "@/lib/omnis-types"
import { TASK_STATUS_LABELS } from "@/lib/constants"
import { flag } from "@/lib/flags"
import { caseKey, listCases, listProgressFor, parseCaseKey } from "@/lib/ip-data"

// ─── 임베딩 동기화 & 벡터 검색 ───────────────────────────
//
// EmbeddingChunk 테이블의 embedding 컬럼은 Prisma 미지원 타입(vector)이라
// 벡터 read/write는 raw SQL로 처리한다. 메타데이터(title/content/hash 등)는
// 일반 Prisma 클라이언트로 다룬다.

export type EmbeddingSource =
  | "OMNIS_CARD"
  | "TASK"
  | "WEEKLY_REPORT"
  | "CHAT_MESSAGE"
  | "IP_CASE"
  | "PHOTO"
  /** 옴니스 코어 등록 유형의 대상(lib/objects/consumer.ts 가 만든다). 기본 검색에는 넣지 않고 types 로만 찾는다 */
  | "OBJECT"

/** 기본 검색 원천 — OBJECT 는 빠진다(types 를 줄 때만 찾는다) */
const ALL_SOURCES: EmbeddingSource[] = [
  "OMNIS_CARD",
  "TASK",
  "WEEKLY_REPORT",
  "CHAT_MESSAGE",
  "IP_CASE",
  "PHOTO",
]

/** 채팅 메시지 임베딩 최소 길이 (짧은 잡담 제외) */
const CHAT_MIN_LENGTH = 15

interface RawChunk {
  title: string
  content: string
}

// ─── 텍스트 추출 (소스별 청킹) ───────────────────────────

export function sectionToText(s: Section): string {
  switch (s.type) {
    case "text":
      return s.body
    case "table":
      return [s.headers.join(" | "), ...s.rows.map((r) => r.join(" | "))].join(
        "\n"
      )
    case "keyvalue":
      return s.pairs
        .filter((p) => p.key || p.value)
        .map((p) => `${p.key}: ${p.value}`)
        .join("\n")
    case "files":
    case "links":
      // 파일/링크 섹션은 ID만 보유 — 임베딩에서 제외
      return ""
  }
}

async function buildOmnisCardChunks(cardId: string): Promise<RawChunk[] | null> {
  const card = await prisma.omnisCard.findUnique({
    where: { id: cardId },
    include: { category: { select: { name: true } } },
  })
  if (!card) return null

  const cc = migrateContent(card.content)
  const head = [card.category?.name, card.title].filter(Boolean).join(" / ")
  const chunks: RawChunk[] = []

  for (const s of cc.sections) {
    const text = sectionToText(s).trim()
    if (!text) continue
    chunks.push({
      title: `${card.title}${s.title ? ` — ${s.title}` : ""}`,
      content: `[옴니스] ${head}\n${s.title ? `${s.title}\n` : ""}${text}`,
    })
  }

  // 섹션이 비어 있어도 제목·태그는 검색되도록 최소 1청크 보장
  if (chunks.length === 0) {
    const tags = card.tags.join(", ")
    chunks.push({
      title: card.title,
      content: `[옴니스] ${head}${tags ? `\n태그: ${tags}` : ""}`,
    })
  }
  return chunks
}

async function buildTaskChunks(taskId: string): Promise<RawChunk[] | null> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: {
      project: { select: { name: true } },
      product: { select: { name: true } },
      checklists: { select: { name: true }, orderBy: { createdAt: "asc" } },
    },
  })
  if (!task || task.archived) return null

  const parts: string[] = []
  parts.push(`상태: ${TASK_STATUS_LABELS[task.status] ?? task.status}`)
  if (task.deadline) {
    const ymd = task.deadline.toISOString().slice(0, 10)
    const overdue =
      task.status !== "DONE" && task.deadline.getTime() < Date.now()
    parts.push(
      overdue
        ? `마감일: ${ymd} — 지연된 업무 (마감일이 지났으나 완료되지 않음)`
        : `마감일: ${ymd}`
    )
  }
  if (task.project?.name) parts.push(`프로젝트: ${task.project.name}`)
  if (task.product?.name) parts.push(`제품: ${task.product.name}`)
  if (task.background) parts.push(`배경: ${task.background}`)
  if (task.expectedResult) parts.push(`기대결과: ${task.expectedResult}`)
  if (task.checklists.length > 0) {
    parts.push(`체크리스트: ${task.checklists.map((c) => c.name).join(", ")}`)
  }
  if ((await flag("TASK_EMBED_FIRST").catch(() => "off")) === "on") {
    const first = await firstMessageOf(taskId)
    if (first) parts.push(taskFirstLine(first.author, first.content))
  }

  return [
    {
      title: task.name,
      content: `[업무] ${task.name}\n${parts.join("\n")}`,
    },
  ]
}

/** 업무 색인의 첫 글 줄 — 글자 수 */
export const TASK_FIRST_CHARS = 300
const SYSTEM_LIKE = /^__/

/** 「첫 글: 이름: 본문 앞 300자」 — 건식 시뮬레이션도 같은 꼴을 쓴다 */
export function taskFirstLine(author: string, content: string): string {
  return `첫 글: ${author}: ${content.replace(/\s+/g, " ").trim().slice(0, TASK_FIRST_CHARS)}`
}

/**
 * 그 업무의 첫 글 — 전사방 글만(업무 색인은 전원이 검색한다. 단톡 · 1:1 글이 새지 않게), 지우지 않은 보통 글 · 시스템 표식 빼고.
 * 주 연결(taskId)과 route 연결(ChatMessageTask) 둘 다 본다
 */
async function firstMessageOf(taskId: string): Promise<{ author: string; content: string } | null> {
  const rows = await prisma.chatMessage.findMany({
    where: { ...PUBLIC_MESSAGE_WHERE, kind: "NORMAL", deletedAt: null, OR: [{ taskId }, { taskLinks: { some: { taskId, removedAt: null } } }] },
    orderBy: { createdAt: "asc" },
    take: 5,
    select: { content: true, author: { select: { name: true } }, externalSpeaker: { select: { name: true } } },
  })
  const m = rows.find((r) => r.content.trim() && !SYSTEM_LIKE.test(r.content.trim()))
  return m ? { author: m.externalSpeaker?.name ?? m.author.name, content: m.content } : null
}

async function buildWeeklyReportChunks(
  reportId: string
): Promise<RawChunk[] | null> {
  const report = await prisma.weeklyReport.findUnique({
    where: { id: reportId },
  })
  if (!report) return null

  const c = (report.content ?? {}) as Record<string, unknown>
  const completed = Array.isArray(c.completed) ? (c.completed as string[]) : []
  const inProgress = Array.isArray(c.inProgress)
    ? (c.inProgress as string[])
    : []

  const parts: string[] = []
  const form = weeklyFormOf(c)
  if (form) parts.push(weeklyFormText(form))
  if (!form && completed.length > 0) parts.push(`완료: ${completed.join(", ")}`)
  if (!form && inProgress.length > 0) parts.push(`진행 중: ${inProgress.join(", ")}`)
  if (typeof c.notes === "string" && c.notes.trim()) {
    parts.push(`비고: ${c.notes.trim()}`)
  }
  if (typeof c.markdown === "string" && c.markdown.trim()) {
    parts.push(c.markdown.trim())
  } else if (typeof c.draft === "string" && c.draft.trim()) {
    parts.push(c.draft.trim())
  }

  const body = parts.join("\n").trim()
  if (!body) return null

  return [{ title: report.title, content: `[주간보고] ${report.title}\n${body}` }]
}

/**
 * 색인해도 되는 글인가 — 전사방이거나 공개 업무의 업무방. 「참여자만」 업무에 묶인 글은 어느 방에 있든 넣지 않는다(lib/task-visibility.ts).
 * 색인은 사람을 가리지 않고 찾히므로, 참여자만 보는 글이 들어가면 남의 검색 · AI 답에 걸린다
 */
export function indexableRoom(kind: string, task: { visibility: string } | null): boolean {
  if (task?.visibility === "MEMBERS") return false
  return kind === "COMPANY" || (kind === "TASK" && task?.visibility === "PUBLIC")
}

async function buildChatMessageChunks(
  messageId: string
): Promise<RawChunk[] | null> {
  const msg = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    include: { author: { select: { name: true } }, task: { select: { name: true, visibility: true } }, room: { select: { kind: true } } },
  })
  if (!msg) return null
  // 사내 지식은 모두가 읽는 글만 — 전사방 글과 공개 업무의 업무방 글. 옴니스 1:1 · 단톡 글은 그 방 사람만 읽는다. 색인에 넣으면 남의 검색에 걸린다
  if (!indexableRoom(msg.room.kind, msg.task)) return null
  // 외부 발화자 글은 참여자 전용 방에만 들어온다. 방 종류가 바뀌어도 색인되지 않게 따로 막는다
  if (msg.externalSpeakerId) return null
  // 지운 글은 본문이 남아 있어도 색인하지 않는다 — 백필이 다시 실으면 지운 말이 검색에 되살아난다.
  if (msg.deletedAt) return null

  const text = msg.content.trim()
  // 시스템 메시지·플레이스홀더·짧은 잡담 제외
  if (msg.kind !== "NORMAL") return null
  if (text.startsWith("__") || text.startsWith("🤖")) return null
  if (text.length < CHAT_MIN_LENGTH) return null

  // 시각을 넣는다. 없으면 "오늘 올렸습니다" 같은 상대 표현을 모델이 질문 시점의 오늘로
  // 읽는다 — 1년 전 이식 대화가 방금 일어난 일로 답변에 섞인 실측이 있다(2026-09-07).
  const when = msg.createdAt.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)
  const lines = [`[채팅 ${when}] ${msg.author.name}: ${text}`]
  if (msg.task?.name) lines.push(`관련 업무: ${msg.task.name}`)
  return [{ title: `${msg.author.name}의 메시지 (${when.slice(0, 10)})`, content: lines.join("\n") }]
}

/**
 * 사진 하나를 청크 하나로 — File.description(사진 설명, lib/photo-describe.ts)에 올린 시각 · 사람 · 업무를 붙인다.
 * 채팅과 같은 범위만: 전사방에 올라온, 지워지지 않은 메시지의 사진.
 */
async function buildPhotoChunks(fileId: string): Promise<RawChunk[] | null> {
  const file = await prisma.file.findUnique({
    where: { id: fileId },
    select: {
      name: true, description: true,
      message: { select: { createdAt: true, deletedAt: true, author: { select: { name: true } }, task: { select: { name: true, visibility: true } }, room: { select: { kind: true } } } },
    },
  })
  const msg = file?.message
  if (!file?.description || !msg || msg.deletedAt || !indexableRoom(msg.room.kind, msg.task)) return null
  const when = msg.createdAt.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)
  const head = `[사진 ${when}] ${msg.author.name}이 올림${msg.task?.name ? ` · 관련 업무: ${msg.task.name}` : ""}`
  return [{ title: `${msg.author.name}의 사진 (${when.slice(0, 10)})`, content: `${head}\n${file.description}` }]
}

const TURN_LABEL: Record<string, string> = {
  us: "우리 차례",
  firm: "대리인 차례",
  none: "대기 없음",
}

/**
 * 지식재산권 한 건을 청크 하나로.
 *
 * 대장의 현재 값만 넣지 않고 진행 이력을 함께 싣는다. "이 상표 어떻게 돼가?" 같은
 * 질문의 답은 현재 단계가 아니라 거쳐 온 과정에 있기 때문이다. 한 건이 기록
 * 수십 줄을 넘기는 일이 없어(가장 많은 건도 열 줄 남짓) 통째로 담아도 청크가
 * 비대해지지 않는다.
 *
 * sourceId 는 "trademark:TM-01" 꼴이다 — 상표와 특허의 번호 체계가 달라 번호만으로는
 * 어느 쪽인지 알 수 없다.
 */
async function buildIpCaseChunks(sourceId: string): Promise<RawChunk[] | null> {
  const parsed = parseCaseKey(sourceId)
  if (!parsed) return null

  const found = (await listCases()).find(
    (c) => c.kind === parsed.kind && c.id === parsed.id
  )
  if (!found) return null

  const label = found.kind === "trademark" ? "상표" : "특허"
  const parts: string[] = [`구분: ${label}`, `관리번호: ${found.id}`]

  if (found.nameKo && found.nameKo !== found.name) parts.push(`국문명: ${found.nameKo}`)
  if (found.classes.length > 0) parts.push(`류: ${found.classes.join(", ")}`)
  if (found.goods) parts.push(`지정상품: ${found.goods}`)
  if (found.holder) parts.push(`${found.kind === "trademark" ? "권리자" : "출원인"}: ${found.holder}`)
  parts.push(`현재 상태: ${found.status}`)
  if (found.appNo) parts.push(`출원번호: ${found.appNo}`)
  if (found.regNo) parts.push(`등록번호: ${found.regNo}`)
  if (found.filedOn) parts.push(`출원일: ${found.filedOn}`)
  if (found.registeredOn) parts.push(`등록일: ${found.registeredOn}`)
  if (found.probability !== null) parts.push(`등록 가능성: ${found.probability}%`)
  if (found.note.trim()) parts.push(`비고: ${found.note.trim()}`)

  const history = await listProgressFor(found.kind, found.id)
  if (history.length > 0) {
    const lines = history.map((h) => {
      // 사건(무슨 일)과, 그 기록이 상태를 명시했으면 그 상태.
      const bits = [h.date, h.event ?? ""]
      if (h.status) bits.push(`→ ${h.status}`)
      if (h.counterpart) bits.push(h.counterpart)
      if (h.nextTurn !== "none") bits.push(TURN_LABEL[h.nextTurn] ?? h.nextTurn)
      if (h.dueOn) bits.push(`기한 ${h.dueOn}`)
      if (h.note.trim()) bits.push(h.note.trim())
      return `- ${bits.join(" · ")}`
    })
    parts.push(`진행 이력 ${history.length}건:\n${lines.join("\n")}`)
  }

  return [
    {
      title: `${found.name} (${label} ${found.id})`,
      content: `[지식재산권] ${found.name}\n${parts.join("\n")}`,
    },
  ]
}

async function buildChunks(
  source: EmbeddingSource,
  sourceId: string
): Promise<RawChunk[] | null> {
  switch (source) {
    case "OMNIS_CARD":
      return buildOmnisCardChunks(sourceId)
    case "TASK":
      return buildTaskChunks(sourceId)
    case "WEEKLY_REPORT":
      return buildWeeklyReportChunks(sourceId)
    case "CHAT_MESSAGE":
      return buildChatMessageChunks(sourceId)
    case "IP_CASE":
      return buildIpCaseChunks(sourceId)
    case "PHOTO":
      return buildPhotoChunks(sourceId)
    case "OBJECT":
      // 옴니스 코어 조각은 소비기(lib/objects/consumer.ts)가 만든다 — 이 길로 만들지 않는다
      return null
  }
}

/** 지금 DB 에 있는 모든 지식재산권 건의 색인 키. 백필과 정리에 쓴다. */
export async function allIpCaseKeys(): Promise<string[]> {
  return (await listCases()).map((c) => caseKey(c.kind, c.id))
}

// ─── 동기화 ──────────────────────────────────────────────

function hashOf(text: string): string {
  return createHash("sha1").update(text).digest("hex")
}

function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`
}

/** 한 엔티티의 모든 임베딩 청크를 삭제한다. */
export async function deleteEmbeddings(
  source: EmbeddingSource,
  sourceId: string
): Promise<void> {
  await prisma.embeddingChunk.deleteMany({ where: { source, sourceId } })
}

/**
 * 한 엔티티의 임베딩을 최신 상태로 동기화한다.
 * - 내용이 바뀐 청크만 재임베딩 (contentHash 비교 → Gemini 호출 절감)
 * - 청크 수가 줄면 남는 청크 삭제
 * - 임베딩 대상이 없으면(soft-delete된 업무 등) 전체 삭제
 */
export async function syncEmbeddings(
  source: EmbeddingSource,
  sourceId: string,
  userId?: string
): Promise<void> {
  const raw = await buildChunks(source, sourceId)
  if (!raw || raw.length === 0) {
    await deleteEmbeddings(source, sourceId)
    return
  }

  const prepared = raw.map((c) => {
    const embedInput = `${c.title}\n${c.content}`
    return { ...c, embedInput, hash: hashOf(embedInput) }
  })

  const existing = await prisma.embeddingChunk.findMany({
    where: { source, sourceId },
    select: { chunkIndex: true, contentHash: true },
  })
  const existingHash = new Map(
    existing.map((e) => [e.chunkIndex, e.contentHash])
  )

  const stale = prepared
    .map((c, index) => ({ c, index }))
    .filter(({ c, index }) => existingHash.get(index) !== c.hash)

  if (stale.length > 0) {
    const vectors = await embedTexts(
      stale.map(({ c }) => c.embedInput),
      "RETRIEVAL_DOCUMENT",
      userId
    )
    for (let k = 0; k < stale.length; k++) {
      const { c, index } = stale[k]
      await prisma.$executeRaw`
        INSERT INTO "EmbeddingChunk"
          ("id", "source", "sourceId", "chunkIndex", "title", "content", "contentHash", "embedding", "createdAt", "updatedAt")
        VALUES
          (gen_random_uuid(), ${source}::"EmbeddingSource", ${sourceId}, ${index}, ${c.title}, ${c.content}, ${c.hash}, ${toVectorLiteral(vectors[k])}::vector, NOW(), NOW())
        ON CONFLICT ("source", "sourceId", "chunkIndex")
        DO UPDATE SET
          "title" = EXCLUDED."title",
          "content" = EXCLUDED."content",
          "contentHash" = EXCLUDED."contentHash",
          "embedding" = EXCLUDED."embedding",
          "updatedAt" = NOW()
      `
    }
  }

  // 청크 수가 줄어든 경우 잉여 청크 제거
  await prisma.embeddingChunk.deleteMany({
    where: { source, sourceId, chunkIndex: { gte: prepared.length } },
  })
}

/**
 * 여러 엔티티를 한 번에 동기화한다 — 백필·이식용.
 *
 * `syncEmbeddings` 는 엔티티마다 Gemini 를 한 번 부른다. 채팅 수천 건을 그렇게 넣으면
 * 하루 호출 한도(500)를 이식 한 번에 다 쓴다. 여기서는 바뀐 청크만 모아 100건씩
 * 묶어 부르므로 호출 수가 1/100 로 준다. 저장 규칙은 `syncEmbeddings` 와 같다.
 */
export async function syncEmbeddingsBatch(
  source: EmbeddingSource,
  sourceIds: string[],
  opts: { userId?: string; onProgress?: (done: number, total: number) => void } = {}
): Promise<{ embedded: number; unchanged: number; removed: number }> {
  const BATCH = 100
  let embedded = 0, unchanged = 0, removed = 0

  for (let i = 0; i < sourceIds.length; i += BATCH) {
    const ids = sourceIds.slice(i, i + BATCH)
    const existing = await prisma.embeddingChunk.findMany({
      where: { source, sourceId: { in: ids } },
      select: { sourceId: true, chunkIndex: true, contentHash: true },
    })
    const hashOfChunk = new Map(existing.map((e) => [`${e.sourceId}#${e.chunkIndex}`, e.contentHash]))

    const stale: { sourceId: string; index: number; title: string; content: string; hash: string; input: string }[] = []
    for (const sourceId of ids) {
      const raw = await buildChunks(source, sourceId)
      if (!raw || raw.length === 0) {
        const { count } = await prisma.embeddingChunk.deleteMany({ where: { source, sourceId } })
        removed += count
        continue
      }
      raw.forEach((c, index) => {
        const input = `${c.title}\n${c.content}`
        const hash = hashOf(input)
        if (hashOfChunk.get(`${sourceId}#${index}`) === hash) { unchanged++; return }
        stale.push({ sourceId, index, title: c.title, content: c.content, hash, input })
      })
      await prisma.embeddingChunk.deleteMany({ where: { source, sourceId, chunkIndex: { gte: raw.length } } })
    }

    if (stale.length > 0) {
      const vectors = await embedTexts(stale.map((s) => s.input), "RETRIEVAL_DOCUMENT", opts.userId)
      for (let k = 0; k < stale.length; k++) {
        const s = stale[k]
        await prisma.$executeRaw`
          INSERT INTO "EmbeddingChunk"
            ("id", "source", "sourceId", "chunkIndex", "title", "content", "contentHash", "embedding", "createdAt", "updatedAt")
          VALUES
            (gen_random_uuid(), ${source}::"EmbeddingSource", ${s.sourceId}, ${s.index}, ${s.title}, ${s.content}, ${s.hash}, ${toVectorLiteral(vectors[k])}::vector, NOW(), NOW())
          ON CONFLICT ("source", "sourceId", "chunkIndex")
          DO UPDATE SET
            "title" = EXCLUDED."title",
            "content" = EXCLUDED."content",
            "contentHash" = EXCLUDED."contentHash",
            "embedding" = EXCLUDED."embedding",
            "updatedAt" = NOW()
        `
      }
      embedded += stale.length
    }
    opts.onProgress?.(Math.min(i + BATCH, sourceIds.length), sourceIds.length)
  }
  return { embedded, unchanged, removed }
}

/**
 * 라우트에서 쓰는 안전 래퍼 — 임베딩 실패가 본 작업(저장)을 막지 않도록
 * 에러를 삼키고 로깅만 한다.
 */
export async function syncEmbeddingsSafe(
  source: EmbeddingSource,
  sourceId: string,
  userId?: string
): Promise<void> {
  try {
    await syncEmbeddings(source, sourceId, userId)
  } catch (err) {
    console.error(`[embeddings] 동기화 실패 ${source}:${sourceId}`, err)
  }
}

/** deleteEmbeddings 안전 래퍼 */
export async function deleteEmbeddingsSafe(
  source: EmbeddingSource,
  sourceId: string
): Promise<void> {
  try {
    await deleteEmbeddings(source, sourceId)
  } catch (err) {
    console.error(`[embeddings] 삭제 실패 ${source}:${sourceId}`, err)
  }
}

// ─── 검색 ────────────────────────────────────────────────

export interface RetrievedChunk {
  id: string
  source: EmbeddingSource
  sourceId: string
  chunkIndex: number
  title: string
  content: string
  /** 코사인 유사도 (0~1, 높을수록 유사) */
  similarity: number
}

export interface RetrieveOptions {
  /** 반환할 최대 청크 수 (기본 8) */
  limit?: number
  /** 검색 대상 소스 (기본: 전체) */
  sources?: EmbeddingSource[]
  /** 이 유사도 미만 결과는 제외 (기본 0) */
  minSimilarity?: number
  /** Gemini 사용량 기록에 연결할 사용자 */
  userId?: string
  /**
   * 옴니스 코어 유형 키 — 주면 그 유형의 OBJECT 조각도 찾는다(typeKey 로 거른다).
   * sources 없이 types 만 주면 OBJECT 조각만, 둘 다 주면 합친다. 유형 키 검사(등록 · 볼 수 있음)는 부르는 쪽이 한다
   */
  types?: string[]
  /**
   * 보는 사람의 공개 범위 토큰(lib/objects/access.ts) — 주면 조각의 visibility 가 이 안에 드는 것만(visibility <@ 토큰).
   * 안 주면 거르지 않는다(예전과 같다)
   */
  visibleTo?: readonly string[]
  /**
   * 이미 만든(또는 만드는 중인) 질문 벡터(RETRIEVAL_QUERY) — 주면 다시 임베딩하지 않는다.
   * 질문 경로가 도구 고르기에 쓴 질문 벡터를 search_knowledge 가 같은 글을 찾을 때 나눠 쓴다(lib/omnis-ask.ts)
   */
  queryVector?: Promise<number[]> | number[]
  /**
   * 묻는 사람이 인턴이면 그 범위(lib/access/principal.ts) — 범위 안 업무 · 그 스레드 글 · 든 방 글 · 연 카드 · 그 사진만.
   * 주간보고 · 지식재산권 · 옴니스 코어 조각은 0. 인턴이 부르는 길(search_knowledge · ask_omnis · 앱 AI)은 반드시 넘긴다
   */
  intern?: { userId: string; scope: InternScope }
}

/**
 * 원천 · 유형 · 공개 범위 조건의 값 — 벡터 · 키워드 검색이 같은 고정 SQL 에 매개변수로 넣는다.
 *   "source" = ANY(sources) OR ("source" = 'OBJECT' AND "typeKey" = ANY(types))   — 빈 배열은 아무것도 고르지 않는다
 *   AND (visibleTo IS NULL OR "visibility" <@ visibleTo)
 *   AND (인턴이 아니면 참, 인턴이면 범위 안 조각만 — 두 검색 SQL 에 같은 글로 적혀 있다)
 * SQL 조각(Prisma.sql)을 끼워 넣지 않는다 — next dev(webpack) 묶음에서는 조각이 jsonb 값으로 바인딩돼
 * 「argument of AND must be type boolean, not type jsonb」 로 검색 전체가 실패했다(lib/chat-rooms.ts taskHeads 와 같은 까닭).
 * 운영 빌드에서는 일어나지 않는다.
 */
export interface ChunkScopeParams {
  sources: EmbeddingSource[]
  types: string[]
  visibleTo: string[] | null
  /** 인턴 범위(없으면 null) — 범위 안 업무 · 그 스레드 글 · 든 방 글 · 연 카드 · 그 사진만. 주간보고는 자기 것만(owner). 다른 원천(지식재산권 · 코어 조각)은 0 */
  intern: { tasks: string[]; cards: string[]; rooms: string[] } | null
  /** 묻는 사람 — 주간보고 조각은 이 사람이 쓴 것만 나온다. 누구인지 모르면 주간보고는 나오지 않는다 */
  owner: string | null
}

export function chunkScopeParams(opts: RetrieveOptions): ChunkScopeParams {
  const types = opts.types?.length ? opts.types : null
  const sources: EmbeddingSource[] = opts.sources?.length ? opts.sources.filter((s) => s !== "OBJECT") : types ? [] : ALL_SOURCES
  const intern = opts.intern
    ? { tasks: [...opts.intern.scope.taskIds], cards: [...opts.intern.scope.cardIds], rooms: [...opts.intern.scope.roomIds] }
    : null
  return { sources, types: types ?? [], visibleTo: opts.visibleTo ? [...opts.visibleTo] : null, intern, owner: opts.intern?.userId ?? opts.userId ?? null }
}

/**
 * 질의 텍스트와 가장 유사한 임베딩 청크를 벡터 검색으로 반환한다.
 * RAG의 retrieval 단계 — 결과를 LLM 프롬프트 컨텍스트로 사용한다.
 */
export async function retrieveContext(
  query: string,
  opts: RetrieveOptions = {}
): Promise<RetrievedChunk[]> {
  const q = query.trim()
  if (!q) return []

  const limit = opts.limit ?? 8
  const minSimilarity = opts.minSimilarity ?? 0

  const queryVec = opts.queryVector ? await opts.queryVector : (await embedTexts([q], "RETRIEVAL_QUERY", opts.userId))[0]
  const vec = toVectorLiteral(queryVec)

  const s = chunkScopeParams(opts)
  const rows = await prisma.$queryRaw<RetrievedChunk[]>`
    SELECT
      "id", "source", "sourceId", "chunkIndex", "title", "content",
      1 - ("embedding" <=> ${vec}::vector) AS "similarity"
    FROM "EmbeddingChunk"
    WHERE "embedding" IS NOT NULL
      AND ("source" = ANY(${s.sources}::"EmbeddingSource"[]) OR ("source"::text = 'OBJECT' AND "typeKey" = ANY(${s.types}::text[])))
      AND (${s.visibleTo}::text[] IS NULL OR "visibility" <@ ${s.visibleTo}::text[])
      AND ("source" <> 'WEEKLY_REPORT'::"EmbeddingSource" OR EXISTS (
        SELECT 1 FROM "WeeklyReport" w WHERE w."id" = "EmbeddingChunk"."sourceId" AND w."ownerId" = ${s.owner}::text))
      AND (${!s.intern}::boolean OR (
        "source" = 'WEEKLY_REPORT'::"EmbeddingSource"
        OR ("source" = 'TASK'::"EmbeddingSource" AND "sourceId" = ANY(${s.intern?.tasks ?? []}::text[]))
        OR ("source" = 'OMNIS_CARD'::"EmbeddingSource" AND "sourceId" = ANY(${s.intern?.cards ?? []}::text[]))
        OR ("source" = 'CHAT_MESSAGE'::"EmbeddingSource" AND EXISTS (
          SELECT 1 FROM "ChatMessage" m WHERE m."id" = "EmbeddingChunk"."sourceId"
            AND (m."taskId" = ANY(${s.intern?.tasks ?? []}::text[]) OR m."roomId" = ANY(${s.intern?.rooms ?? []}::text[]))))
        OR ("source" = 'PHOTO'::"EmbeddingSource" AND EXISTS (
          SELECT 1 FROM "File" f LEFT JOIN "ChatMessage" m ON m."id" = f."messageId" WHERE f."id" = "EmbeddingChunk"."sourceId"
            AND (f."taskId" = ANY(${s.intern?.tasks ?? []}::text[]) OR m."taskId" = ANY(${s.intern?.tasks ?? []}::text[]) OR m."roomId" = ANY(${s.intern?.rooms ?? []}::text[]))))
      ))
    ORDER BY "embedding" <=> ${vec}::vector
    LIMIT ${limit}
  `

  return rows.filter((r) => r.similarity >= minSimilarity)
}

// ─── 하이브리드 검색 (벡터 + 키워드, RRF) ──────────────────────────
//
// 벡터만으로는 "케이바이오랩스", "비보젤" 같은 고유명사 질문을 놓친다. 벤치(2026-09-09,
// mydocs/working/2026-09-09-benchmark-round1.md)에서 키워드 일치를 RRF 로 섞으면 같은 모델에서
// 0.1~0.2 점 오르고 비용은 같았다. Neon 에서 BM25 확장(pg_search)이 2026-09-21 에 끝나
// ILIKE 로 센다 — 청크가 수만 건이라 충분히 빠르다.

const KEYWORD_STOP = new Set([
  "어디까지", "진행", "진행됐어", "됐어", "어떻게", "뭐야", "누가", "언제", "어느", "어땠어", "결과", "건은", "건에서",
  "이랑", "그리고", "대해", "대한", "관련", "최근", "올린", "무엇", "뭘", "했고", "했어", "정했어", "있었어", "하기로",
  "알려줘", "알려", "보여줘", "정리해줘", "몇", "전부", "모두",
])
const KEYWORD_PARTICLES = ["이랑", "에서는", "에서", "으로", "은요", "는요", "이야", "이나", "까지", "부터", "에게", "한테", "처럼", "보다", "은", "는", "이", "가", "을", "를", "의", "에", "도", "로", "과", "와", "랑"]

/**
 * 질문에서 검색어를 뽑는다. 형태소 분석 없이 조사만 걷어내는 거친 방식이다.
 * "케이바이오랩스 검수사진이랑" → "케이바이오랩스", "검수사진".
 */
export function extractKeywords(question: string): string[] {
  const raw = question.replace(/[?？!.,·()\[\]"'“”]/g, " ").split(/\s+/).filter(Boolean)
  const out = new Set<string>()
  for (const tok of raw) {
    let t = tok
    for (const p of KEYWORD_PARTICLES) {
      if (t.length > p.length + 1 && t.endsWith(p)) { t = t.slice(0, -p.length); break }
    }
    if (t.length < 2 || KEYWORD_STOP.has(t) || KEYWORD_STOP.has(tok)) continue
    if (/^\d+$/.test(t)) continue
    out.add(t)
  }
  return [...out]
}

interface KeywordRow { id: string; source: EmbeddingSource; sourceId: string; chunkIndex: number; title: string; content: string; hits: number }

/**
 * 벡터 상위 20 + 키워드 상위 20 을 RRF(1/(60+순위))로 합쳐 상위 limit 개.
 * similarity 는 벡터 쪽 값이고, 키워드로만 잡힌 청크는 0 이다.
 */
export async function retrieveHybrid(
  query: string,
  opts: RetrieveOptions = {}
): Promise<{ chunks: RetrievedChunk[]; keywords: string[] }> {
  const q = query.trim()
  if (!q) return { chunks: [], keywords: [] }
  const limit = opts.limit ?? 8
  const keywords = extractKeywords(q)
  const likes = keywords.map((k) => `%${k}%`)
  const s = chunkScopeParams(opts)

  const [vec, kw] = await Promise.all([
    retrieveContext(q, { ...opts, limit: 20, minSimilarity: 0 }),
    keywords.length === 0
      ? Promise.resolve([] as KeywordRow[])
      : prisma.$queryRaw<KeywordRow[]>`
          SELECT "id","source","sourceId","chunkIndex","title","content",
                 (SELECT count(*)::int FROM unnest(${likes}::text[]) AS l(p) WHERE "content" ILIKE l.p OR "title" ILIKE l.p) AS hits
          FROM "EmbeddingChunk"
          WHERE ("source" = ANY(${s.sources}::"EmbeddingSource"[]) OR ("source"::text = 'OBJECT' AND "typeKey" = ANY(${s.types}::text[])))
            AND (${s.visibleTo}::text[] IS NULL OR "visibility" <@ ${s.visibleTo}::text[])
            AND ("source" <> 'WEEKLY_REPORT'::"EmbeddingSource" OR EXISTS (
              SELECT 1 FROM "WeeklyReport" w WHERE w."id" = "EmbeddingChunk"."sourceId" AND w."ownerId" = ${s.owner}::text))
            AND (${!s.intern}::boolean OR (
              "source" = 'WEEKLY_REPORT'::"EmbeddingSource"
              OR ("source" = 'TASK'::"EmbeddingSource" AND "sourceId" = ANY(${s.intern?.tasks ?? []}::text[]))
              OR ("source" = 'OMNIS_CARD'::"EmbeddingSource" AND "sourceId" = ANY(${s.intern?.cards ?? []}::text[]))
              OR ("source" = 'CHAT_MESSAGE'::"EmbeddingSource" AND EXISTS (
                SELECT 1 FROM "ChatMessage" m WHERE m."id" = "EmbeddingChunk"."sourceId"
                  AND (m."taskId" = ANY(${s.intern?.tasks ?? []}::text[]) OR m."roomId" = ANY(${s.intern?.rooms ?? []}::text[]))))
              OR ("source" = 'PHOTO'::"EmbeddingSource" AND EXISTS (
                SELECT 1 FROM "File" f LEFT JOIN "ChatMessage" m ON m."id" = f."messageId" WHERE f."id" = "EmbeddingChunk"."sourceId"
                  AND (f."taskId" = ANY(${s.intern?.tasks ?? []}::text[]) OR m."taskId" = ANY(${s.intern?.tasks ?? []}::text[]) OR m."roomId" = ANY(${s.intern?.rooms ?? []}::text[]))))
            ))
            AND EXISTS (SELECT 1 FROM unnest(${likes}::text[]) AS l(p) WHERE "content" ILIKE l.p OR "title" ILIKE l.p)
          ORDER BY hits DESC, "updatedAt" DESC
          LIMIT 20`,
  ])

  const score = new Map<string, { s: number; row: RetrievedChunk }>()
  const add = (rows: (RetrievedChunk | KeywordRow)[]) =>
    rows.forEach((r, i) => {
      const cur = score.get(r.id)
      const row: RetrievedChunk = cur?.row ?? { ...r, similarity: "similarity" in r ? r.similarity : 0 }
      score.set(r.id, { s: (cur?.s ?? 0) + 1 / (60 + i + 1), row })
    })
  add(vec)
  add(kw)
  const chunks = [...score.values()].sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.row)
  return { chunks: await withFollowUps(chunks), keywords }
}

const FOLLOW_UP_DAYS = 7
const FOLLOW_UP_MAX = 6
const FOLLOW_UP_CHARS = 900

/**
 * 채팅 조각 뒤에 「이후 대화」를 붙인다.
 *
 * 결정이 바뀌는 대화에서 정정은 대개 짧은 답장이다 — 「그럼 월요일 주문으로 할게요」,
 * 「스탠다드로 변경해주세요」. 주제어가 없어 검색에 걸리지 않고, 걸리는 것은 주제어가 든 옛 말이다.
 * 실측(2026-10-02, 결정이 바뀐 10문항): 틀린 4문항 모두 옛 말은 상위 5위 안, 정정은 상위 20위 밖이었다.
 * 그래서 순위를 바꾸는 대신, 걸린 말 뒤에 같은 업무(없으면 같은 방)의 이후 대화를 붙여 모델이 정정을 보게 한다.
 */
export async function withFollowUps(chunks: RetrievedChunk[]): Promise<RetrievedChunk[]> {
  const chatIds = chunks.filter((c) => c.source === "CHAT_MESSAGE").map((c) => c.sourceId)
  if (chatIds.length === 0) return chunks
  const heads = await prisma.chatMessage.findMany({
    where: { id: { in: chatIds } },
    select: { id: true, roomId: true, taskId: true, createdAt: true },
  })
  const after = new Map<string, string>()
  await Promise.all(
    heads.map(async (h) => {
      const rows = await prisma.chatMessage.findMany({
        where: {
          ...(h.taskId ? { taskId: h.taskId } : { roomId: h.roomId }),
          // 색인은 전사방 글만 든다. 이후 대화도 같다 — 같은 업무에 이어진 참여자 전용 방 글이 검색 · 답변 근거로 새지 않게
          ...PUBLIC_MESSAGE_WHERE,
          createdAt: { gt: h.createdAt, lt: new Date(h.createdAt.getTime() + FOLLOW_UP_DAYS * 86_400_000) },
          kind: "NORMAL",
          deletedAt: null,
          externalSpeakerId: null,
        },
        orderBy: { createdAt: "asc" },
        take: FOLLOW_UP_MAX * 2,
        select: { content: true, createdAt: true, author: { select: { name: true } } },
      })
      // 시스템 표식(__…)은 여기서 거른다. Prisma 의 startsWith: "__" 는 LIKE '__%' 가 되는데
      // LIKE 에서 _ 는 아무 글자 하나라 두 글자 이상인 글을 전부 걸러 버린다.
      let text = ""
      for (const m of rows.filter((r) => !r.content.startsWith("__")).slice(0, FOLLOW_UP_MAX)) {
        const when = m.createdAt.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16)
        const line = `[채팅 ${when}] ${m.author.name}: ${m.content.trim().slice(0, 200)}\n`
        if (text.length + line.length > FOLLOW_UP_CHARS) break
        text += line
      }
      if (text) after.set(h.id, text.trimEnd())
    })
  )
  return chunks.map((c) =>
    c.source === "CHAT_MESSAGE" && after.has(c.sourceId)
      ? { ...c, content: `${c.content}\n[이후 대화 — 같은 사안이면 늦은 말이 최종이다]\n${after.get(c.sourceId)}` }
      : c
  )
}
