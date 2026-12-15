"use client"

import {
  Children,
  useState,
  useRef,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { CopyableSheet } from "./copyable-sheet"
import { clipFromSelection, putClip } from "./answer-copy"
import { formatDistanceToNow } from "date-fns"
import { ko } from "date-fns/locale"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  BubbleChatSparkIcon,
  BubbleChatQuestionIcon,
  ArrowUp01Icon,
  ArrowDown01Icon,
} from "@hugeicons/core-free-icons"
import type { EmbeddingSource } from "@/lib/embeddings"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { BrandLoader } from "@/components/brand/brand-loader"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from "@/components/ui/tooltip"

import { apiUrl } from "@/lib/base-path"
import { ThumbImage } from "@/components/chat/thumb-image"
import { albumPhotos } from "@/lib/photo-album"
import { PhotoAlbum } from "@/components/omnis/photo-album"
import { SourceFactsProvider, SourceFiles, useSourceFact, useSourceFacts } from "@/components/omnis/source-files"
import { detailHref } from "@/lib/company-info"
import { splitWords } from "@/lib/agent/stream-words"
/**
 * 서버가 쓰는 것과 **같은** 타입을 가져온다. 여기서 따로 선언해 두면 서버 쪽에
 * 값이 늘어났을 때 조용히 어긋나고, sourceHref 가 undefined 를 돌려주고,
 * 그 값이 <Link href> 로 들어가 페이지 전체가 흰 화면이 된다. 실제로 IP_CASE 가
 * 그렇게 됐다.
 */
type SourceType = EmbeddingSource

interface Source {
  id: string
  source: SourceType
  sourceId: string
  title: string
  sourceLabel: string
  similarity: number
}

interface QA {
  id: string
  question: string
  answer: string
  sources: Source[]
  createdAt?: string
}

const EXAMPLES = [
  "회사 매출과 재무 현황 알려줘",
  "보유한 인증과 특허가 뭐가 있어?",
  "진행 중인 업무를 요약해줘",
]

/**
 * 출처를 열 주소. 열 곳이 없으면 null 을 준다.
 *
 * default 분기가 핵심이다. EmbeddingSource 에 값이 늘어나도 여기서 null 로 떨어질 뿐,
 * undefined 가 <Link href> 에 들어가 화면 전체를 날리지는 않는다.
 */
function sourceHref(s: Source): string | null {
  switch (s.source) {
    case "OMNIS_CARD":
      return `/omnis/${s.sourceId}`
    case "TASK":
      return `/tasks/${s.sourceId}`
    case "WEEKLY_REPORT":
      return `/reports/${s.sourceId}`
    case "CHAT_MESSAGE":
      // 글이 어느 방 · 업무에 있는지는 서버가 권한을 보고 알려 준다(useSourceHref · components/omnis/source-files.tsx).
      // 예전에는 늘 전사방으로 갔다 — 업무 스레드 · 단톡방 글이면 엉뚱한 곳이었다(2026-11-12 기능 요청)
      return null
    case "IP_CASE":
      return "/ip/register"
    case "PHOTO":
      // 사진 자체를 새 탭으로 연다 — 찾던 것이 사진이다
      return apiUrl(`/api/files/${s.sourceId}/raw`)
    case "OBJECT": {
      // 옴니스 코어 대상(연혁 · 국가과제 · 기관 …) — 회사 정보 탭의 한 건 상세로 연다(권한은 그 화면이 다시 본다). sourceId 는 "<유형>:<id>"
      const at = s.sourceId.indexOf(":")
      return at > 0 ? detailHref(s.sourceId.slice(0, at), s.sourceId.slice(at + 1)) : null
    }
    default:
      // 위 case 가 하나라도 빠지면 여기서 컴파일이 깨진다 — 흰 화면 대신
      // 빌드가 먼저 막힌다. 런타임에 모르는 값이 와도 null 이라 안전하다.
      s.source satisfies never
      return null
  }
}

function relativeTime(iso?: string): string {
  if (!iso) return ""
  try {
    return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: ko })
  } catch {
    return ""
  }
}

// ─── 답변 마크다운 렌더링 ────────────────────────────────

interface HNode {
  type: string
  value?: string
  tagName?: string
  children?: HNode[]
}

/** hast 노드의 텍스트를 재귀로 이어붙인다 */
function hastText(node: HNode): string {
  if (node.type === "text") return node.value ?? ""
  return (node.children ?? []).map(hastText).join("")
}

/** 마크다운 표(hast table 노드)를 헤더·행 배열로 변환 */
function parseHastTable(node: HNode): { headers: string[]; rows: string[][] } {
  const headers: string[] = []
  const rows: string[][] = []
  for (const sec of node.children ?? []) {
    if (sec.type !== "element") continue
    const trs = (sec.children ?? []).filter(
      (n) => n.type === "element" && n.tagName === "tr"
    )
    for (const tr of trs) {
      const cells = (tr.children ?? []).filter(
        (c) => c.type === "element" && (c.tagName === "td" || c.tagName === "th")
      )
      if (sec.tagName === "thead") {
        cells.forEach((c) => headers.push(hastText(c).trim()))
      } else {
        rows.push(cells.map((c) => hastText(c).trim()))
      }
    }
  }
  return { headers, rows }
}

/** 출처를 열 주소 — 채팅 글은 서버가 알려 준 원문 자리(방 · 업무방 + 그 글), 나머지는 sourceHref */
function useSourceHref(source?: Source): string | null {
  const fact = useSourceFact(source?.source === "CHAT_MESSAGE" ? source.sourceId : undefined)
  if (!source) return null
  return source.source === "CHAT_MESSAGE" ? (fact?.href ?? null) : sourceHref(source)
}

/** 각주 배지 — 출처가 있으면 호버 미리보기 + 클릭 이동, 없으면 단순 배지 */
function Citation({ num, source }: { num: string; source?: Source }) {
  const router = useRouter()
  const href = useSourceHref(source)
  const fact = useSourceFact(source?.source === "CHAT_MESSAGE" ? source.sourceId : undefined)
  if (!source) {
    return <span className="omnis-citation">{num}</span>
  }
  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        className={
          href ? "omnis-citation omnis-citation--link" : "omnis-citation"
        }
        onClick={href ? () => (source.source === "PHOTO" ? window.open(href, "_blank", "noopener") : router.push(href)) : undefined}
        // 출처를 가리키면 그 화면을 미리 받아 둔다 — router.push 는 링크처럼 저절로 미리 받지 않는다
        onPointerEnter={href ? () => router.prefetch(href) : undefined}
        onFocus={href ? () => router.prefetch(href) : undefined}
      >
        {num}
      </TooltipTrigger>
      <TooltipContent>
        {fact ? `${fact.place} · ${fact.author} — 원문 글로` : `${source.sourceLabel} · ${source.title}`}
      </TooltipContent>
    </Tooltip>
  )
}

/** 마크다운 표는 react-spreadsheet 읽기 전용 그리드로 렌더. 칸 안의 「[3]」 은 누르는 근거 번호로 그린다(행마다 근거) */
const tableComponent =
  (renderValue: (value: string) => ReactNode): Components["table"] =>
  // eslint-disable-next-line react/display-name
  ({ node, children }) => {
    const parsed = node ? parseHastTable(node as unknown as HNode) : null
    if (!parsed || (parsed.headers.length === 0 && parsed.rows.length === 0)) {
      return <table>{children}</table>
    }
    // 칸을 끌어 고르고 Ctrl/⌘+C 하면 표 그대로 복사된다(./copyable-sheet.tsx)
    return <CopyableSheet headers={parsed.headers} rows={parsed.rows} className="my-2" renderValue={renderValue} />
  }

/**
 * 모델은 줄바꿈 한 번으로 줄을 나눠 쓴다(「**관리번호:** …⏎**현재 단계:** …」). 마크다운은 이것을 한 문단으로
 * 붙여 버리므로 줄 끝에 hard break(공백 두 칸)를 넣는다. 목록 · 표 · 제목 · 인용 · 코드 블록 줄은 건드리지 않는다.
 * 줄 바로 아래가 `---` 면 그 줄이 제목(setext)으로 바뀌므로 빈 줄을 끼운다.
 */
function keepLineBreaks(md: string): string {
  const lines = md.split("\n")
  const BLOCK = /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|\||>|```)/
  const RULE = /^\s*(-{3,}|\*{3,}|_{3,}|={3,})\s*$/
  let inCode = false
  return lines
    .map((line, i) => {
      if (/^\s*```/.test(line)) {
        inCode = !inCode
        return line
      }
      const next = lines[i + 1]
      if (inCode || next === undefined || !line.trim() || !next.trim()) return line
      if (RULE.test(next)) return RULE.test(line) ? line : `${line}\n`
      if (BLOCK.test(next) || /^\s*(\||#{1,6}\s)/.test(line) || RULE.test(line)) return line
      return `${line}  `
    })
    .join("\n")
}

/** 각주 토큰 — [1] · [1, 2] · [7-9]. 모델이 여러 번호를 한 괄호에 묶어 쓴다 */
const CITE_TOKEN = /(\[\d+(?:\s*[,，~–-]\s*\d+)*\])/
/** 출원·등록·사건번호처럼 하이픈으로 이은 번호 (10-2766706, 10-2021-0119577) */
const ID_NUMBER = /(\b\d{2,}(?:-\d{2,})+\b)/

/** "[1, 3-5]" → [1, 3, 4, 5]. 범위가 20을 넘으면 연도 같은 것으로 보고 펼치지 않는다 */
function citeNumbers(token: string): number[] {
  const nums: number[] = []
  for (const part of token.slice(1, -1).split(/\s*[,，]\s*/)) {
    const range = /^(\d+)\s*[~–-]\s*(\d+)$/.exec(part)
    if (range) {
      const [a, b] = [Number(range[1]), Number(range[2])]
      if (b < a || b - a > 20) return []
      for (let n = a; n <= b; n++) nums.push(n)
    } else if (/^\d+$/.test(part)) nums.push(Number(part))
  }
  return nums
}

/** qa.sources를 클로저로 잡아 각주를 출처와 연결한 마크다운 컴포넌트 생성 */
/** 흐르는 답 — 글 조각을 단어마다 span 으로. 새로 그려진 span 만 .stream-word 로 150ms 흐리게 나타난다(lib/agent/stream-words.ts) */
function fadeWords(node: ReactNode, keyBase: string | number): ReactNode {
  if (typeof node === "string")
    return splitWords(node).map((p, i) => (p.word ? <span key={`w${keyBase}-${i}`} className="stream-word">{p.text}</span> : p.text))
  if (Array.isArray(node)) return node.map((n, i) => (typeof n === "string" ? fadeWords(n, `${keyBase}-${i}`) : n))
  return node
}

function buildMarkdownComponents(sources: Source[], streaming = false): Components {
  // 출처 번호 범위를 벗어난 괄호([2024-2025] 같은 것)는 각주로 보지 않는다
  const maxCite = sources.length || 30

  const decorateText = (text: string, keyBase: number): ReactNode => {
    if (!text.includes("[") && !/\d-\d/.test(text)) return text
    const out: ReactNode[] = []
    text.split(CITE_TOKEN).forEach((seg, i) => {
      if (i % 2 === 1) {
        const nums = citeNumbers(seg)
        if (nums.length > 0 && nums.every((n) => n >= 1 && n <= maxCite)) {
          nums.forEach((n, j) =>
            out.push(<Citation key={`${keyBase}-${i}-${j}`} num={String(n)} source={sources[n - 1]} />)
          )
          return
        }
      }
      seg.split(ID_NUMBER).forEach((s, k) => {
        if (!s) return
        out.push(
          k % 2 === 1 ? (
            <span key={`${keyBase}-${i}-n${k}`} className="omnis-nowrap">
              {s}
            </span>
          ) : (
            s
          )
        )
      })
    })
    return out
  }

  const decorate = (children: ReactNode): ReactNode =>
    Children.map(children, (child, idx) => (typeof child === "string" ? (streaming ? fadeWords(decorateText(child, idx), idx) : decorateText(child, idx)) : child))
  // 표 칸은 단어마다 흐리게 하지 않는다 — 칸이 깜빡여 읽기 어렵다(코드 블록은 decorate 를 거치지 않는다)
  const decorateCell = (children: ReactNode): ReactNode =>
    Children.map(children, (child, idx) => (typeof child === "string" ? decorateText(child, idx) : child))

  return {
    p: ({ children }) => <p>{decorate(children)}</p>,
    li: ({ children }) => <li>{decorate(children)}</li>,
    strong: ({ children }) => <strong>{decorate(children)}</strong>,
    em: ({ children }) => <em>{decorate(children)}</em>,
    h1: ({ children }) => <h3>{decorate(children)}</h3>,
    h2: ({ children }) => <h3>{decorate(children)}</h3>,
    h3: ({ children }) => <h3>{decorate(children)}</h3>,
    h4: ({ children }) => <h4>{decorate(children)}</h4>,
    td: ({ children }) => <td>{decorateCell(children)}</td>,
    th: ({ children }) => <th>{decorateCell(children)}</th>,
    table: tableComponent((value) => decorateText(value, 0)),
  }
}

export function OmnisAsk({ variant = "page" }: { variant?: "page" | "dock" }) {
  const dock = variant === "dock"
  const [question, setQuestion] = useState("")
  const [loading, setLoading] = useState(false)
  const [initializing, setInitializing] = useState(true)
  const [history, setHistory] = useState<QA[]>([])
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // 저장된 질문 내역 불러오기
  useEffect(() => {
    let cancelled = false
    fetch(apiUrl("/api/omnis/ask"))
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setHistory(data as QA[])
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setInitializing(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const ask = useCallback(async (raw: string) => {
    const q = raw.trim()
    if (q.length < 2) {
      toast.error("질문을 2자 이상 입력해 주세요")
      return
    }
    setLoading(true)
    try {
      const res = await fetch(apiUrl("/api/omnis/ask"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? "답변 생성에 실패했습니다")

      setHistory((prev) => [data as QA, ...prev])
      setQuestion("")
      textareaRef.current?.focus()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "오류가 발생했습니다")
    } finally {
      setLoading(false)
    }
  }, [])

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (!loading) ask(question)
    }
  }

  return (
    <div
      className={
        dock
          ? "min-h-0 flex-1 overflow-auto"
          : "h-full overflow-auto"
      }
    >
      <div
        className={
          dock
            ? "px-3 py-3"
            : "mx-auto w-full max-w-[760px] px-6 pb-20 pt-10 sm:px-8"
        }
      >
        {/* 헤더 (페이지 변형만) */}
        {!dock && (
          <div className="mb-6">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <HugeiconsIcon icon={BubbleChatSparkIcon} size={18} />
              </div>
              <h1 className="text-[20px] font-bold tracking-[-0.02em]">
                옴니스에게 질문
              </h1>
            </div>
            <p className="mt-1.5 text-[13px] text-muted-foreground">
              자연어로 물어보면 옴니스 카드·업무·주간보고·채팅을 모두 검색해
              답해 드려요.
            </p>
          </div>
        )}

        {/* 질문 입력 */}
        <div className="rounded-xl border bg-card shadow-[0_4px_12px_rgba(0,0,0,0.04)] focus-within:border-border-strong">
          <textarea
            ref={textareaRef}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            disabled={loading}
            aria-label="옴니스에게 보낼 질문"
            placeholder="예: 작년 매출이 얼마였어?"
            className="block w-full resize-none bg-transparent px-4 pt-3.5 text-[14px] outline-none placeholder:text-muted-foreground disabled:opacity-60"
          />
          <div className="flex items-center justify-between gap-2 px-3 pb-3 pt-1">
            <Button
              size="lg"
              onClick={() => ask(question)}
              disabled={loading || question.trim().length < 2}
              className="ml-auto gap-1.5 ai-rainbow-border"
            >
              {loading ? (
                <Spinner />
              ) : (
                <HugeiconsIcon icon={ArrowUp01Icon} size={15} />
              )}
              질문하기
            </Button>
          </div>
        </div>

        {/* 답변 생성 중 — 스켈레톤 */}
        {loading && (
          <div className="mt-7">
            <SkeletonAnswer caption="옴니스가 사내 지식에서 답을 찾는 중..." />
          </div>
        )}

        {/* 질문 내역 로딩 중 — 스켈레톤 */}
        {initializing && (
          <div className="mt-7 flex flex-col gap-7">
            <SkeletonAnswer />
            <SkeletonAnswer />
          </div>
        )}

        {/* 빈 상태 — 예시 질문 */}
        {!initializing && history.length === 0 && !loading && (
          <div className="mt-8">
            <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              이렇게 물어보세요
            </div>
            <div className="flex flex-col gap-2">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => {
                    setQuestion(ex)
                    ask(ex)
                  }}
                  className="flex items-center gap-2.5 rounded-lg border bg-card px-4 py-3 text-left text-[13px] transition-colors hover:border-border-strong hover:bg-muted/40"
                >
                  <HugeiconsIcon
                    icon={BubbleChatQuestionIcon}
                    size={15}
                    className="shrink-0 text-muted-foreground"
                  />
                  {ex}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 답변 내역 (최신순) */}
        {history.length > 0 && (
          <div className="mt-7 flex flex-col gap-7">
            {history.map((qa) => (
              <AnswerBlock key={qa.id} qa={qa} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** 데이터 로딩 중 표시되는 스켈레톤. caption이 있으면 답변 생성 중, 없으면 내역 로딩. */
function SkeletonAnswer({ caption }: { caption?: string }) {
  return (
    <div>
      {caption ? (
        <div className="mb-2.5 flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <BrandLoader size={16} />
          {caption}
        </div>
      ) : (
        <div className="mb-2.5 flex items-start gap-2">
          <Skeleton className="mt-0.5 h-4 w-4 shrink-0 rounded" />
          <Skeleton className="h-5 w-2/5" />
        </div>
      )}
      <div className="rounded-xl border bg-card p-4">
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-3.5 w-[88%]" />
          <Skeleton className="h-3.5 w-full" />
          <Skeleton className="h-3.5 w-[70%]" />
          <Skeleton className="h-3.5 w-[92%]" />
        </div>
      </div>
    </div>
  )
}

function AnswerBlock({ qa }: { qa: QA }) {
  const time = relativeTime(qa.createdAt)
  return (
    <div>
      {/* 질문 */}
      <div className="mb-2.5 flex items-start gap-2">
        <HugeiconsIcon
          icon={BubbleChatQuestionIcon}
          size={16}
          className="mt-0.5 shrink-0 text-primary"
        />
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold leading-snug">
            {qa.question}
          </h2>
          {time && (
            <span className="text-[11px] text-muted-foreground">{time}</span>
          )}
        </div>
      </div>

      {/* 답변 + 출처 */}
      <div className="rounded-xl border bg-card p-4">
        <OmnisAnswerBody answer={qa.answer} sources={qa.sources} />
      </div>
    </div>
  )
}

/**
 * 답 본문(마크다운 · 각주) + 접힌 참고 자료. 이 화면과 메신저 옴니스 방(components/messenger/omnis-room.tsx)이 같이 쓴다 —
 * 따로 그리면 각주 · 표 · 출처 링크가 두 화면에서 어긋난다.
 */
export function OmnisAnswerBody({ answer, sources, streaming = false }: { answer: string; sources: Source[]; streaming?: boolean }) {
  const components = useMemo(() => buildMarkdownComponents(sources, streaming), [sources, streaming])
  // 답이 가리킨 사진은 본문 아래에 한 묶음으로 — 각주 배지만으로는 무슨 사진인지 하나씩 눌러 봐야 안다
  const album = useMemo(
    () => albumPhotos(answer, sources).map(({ photo, num }) => ({ sourceId: photo.sourceId, title: photo.title, num })),
    [answer, sources]
  )
  const qa = { answer, sources }
  // 채팅 출처의 원문 자리 · 첨부 — 각주 바로가기와 답 아래 파일 카드가 같이 쓴다
  const facts = useSourceFacts(sources)
  return (
    <SourceFactsProvider value={facts}>
      <TooltipProvider delay={150}>
        {/* 화면 글을 끌어 고른 복사 — 표는 표로, 각주 배지는 빼고(./answer-copy.ts). 고른 것이 없으면(표 칸 범위) 표가 맡는다 */}
        <div
          className="omnis-md"
          data-omnis-answer
          onCopy={(e) => {
            const clip = clipFromSelection(window.getSelection())
            if (!clip) return
            e.preventDefault()
            // 문서에 붙은 react-spreadsheet 의 복사 듣기가 글만 다시 쓰지 않게 여기서 멈춘다
            e.stopPropagation()
            putClip(e.clipboardData, clip)
          }}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
            {keepLineBreaks(qa.answer)}
          </ReactMarkdown>
        </div>
      </TooltipProvider>

      <PhotoAlbum photos={album} />
      <SourceFiles answer={answer} sources={sources} facts={facts} />

      {/* 참고 자료 — 하단에 접힌 상태로 제공 */}
      {qa.sources.length > 0 && (
        <details className="group mt-3 border-t pt-2.5 in-data-[messenger]:mt-4 in-data-[messenger]:pt-3">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[10.5px] in-data-[messenger]:min-h-9 in-data-[messenger]:gap-2 in-data-[messenger]:text-[13.5px] font-semibold uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={12}
              className="-rotate-90 transition-transform in-data-[messenger]:size-[16px] group-open:rotate-0"
            />
            참고한 자료 {qa.sources.length}건
          </summary>
          <div className="mt-2 flex flex-col gap-1.5 in-data-[messenger]:gap-2">
            {qa.sources.map((s, i) => (
              <SourceRow key={s.id} index={i} source={s} />
            ))}
          </div>
        </details>
      )}
    </SourceFactsProvider>
  )
}

/** 출처 한 줄. 열 곳이 없으면 링크가 아니라 그냥 줄로 그린다. */
function SourceRow({ index, source }: { index: number; source: Source }) {
  const href = useSourceHref(source)
  const photo = source.source === "PHOTO"
  // 사진은 화면이 아니라 파일이라 새 탭으로 연다
  const external = (href?.startsWith("http") ?? false) || photo
  const body = (
    <>
      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-primary/10 font-mono text-[9px] font-semibold text-primary in-data-[messenger]:size-[22px] in-data-[messenger]:text-[12px]">
        {index + 1}
      </span>
      {photo && (
        // WebP 미리보기 — 원본은 평균 1.4MB 라 목록에 그대로 띄우지 않는다
        <ThumbImage
          fileId={source.sourceId}
          original={apiUrl(`/api/files/${source.sourceId}/raw?w=96`)}
          cssWidth={44}
          loading="lazy"
          className="h-8 w-8 shrink-0 rounded object-cover in-data-[messenger]:size-11"
        />
      )}
      <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground in-data-[messenger]:text-[12.5px]">
        {source.sourceLabel}
      </span>
      <span className="flex-1 truncate font-medium">{source.title}</span>
      <span className="shrink-0 font-mono text-[10px] text-muted-foreground in-data-[messenger]:text-[12.5px]">
        {source.similarity}%
      </span>
    </>
  )
  const base =
    "flex items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-[12px] in-data-[messenger]:gap-2.5 in-data-[messenger]:rounded-lg in-data-[messenger]:px-3.5 in-data-[messenger]:py-2.5 in-data-[messenger]:text-[14.5px]"

  if (!href) {
    return <div className={base}>{body}</div>
  }
  return (
    <Link
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noreferrer" : undefined}
      className={`${base} transition-colors hover:border-border-strong hover:bg-muted`}
    >
      {body}
    </Link>
  )
}
