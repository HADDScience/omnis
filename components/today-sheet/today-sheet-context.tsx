"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { apiUrl } from "@/lib/base-path"
import { deckCards, emptyProgress, type Card, type Progress, type ReviewDeckCard } from "@/lib/today-sheet/deck"
import type { Deck, ReviewPick, TodaySheet } from "@/lib/today-sheet/types"
import { TodaySheetView } from "./today-sheet-view"

/**
 * 오늘 아침 시트 — 상태와 서버 왕복. 메신저 셸(MessengerShell)이 감싸고, 입구 카드(TodayEntry)와 시트가 이 문맥을 읽는다.
 * 스위치가 꺼져 있으면(enabled=false) 문맥이 null 이라 입구 · 시트 · 알림 열기 모두 없다.
 * 푸시 알림은 /chat?today=1(또는 today=review)로 연다 — 처음 그릴 때 한 번 읽고 주소에서 지운다.
 */
interface TodaySheetState {
  me: string
  sheet: TodaySheet | null
  progress: Progress
  done: { brief: boolean; review: boolean }
  open: Deck | null
  deck: Deck
  pos: number
  cards: Card[]
  peek: string | null
  openDeck: (d: Deck) => void
  close: () => void
  go: (delta: number) => void
  later: () => void
  answer: (itemId: string, text: string, close?: "resolved" | "dismiss") => Promise<void>
  pick: (card: ReviewDeckCard, pick: ReviewPick, label: string) => Promise<void>
  split: (cardId: string) => void
  setPeek: (cardId: string | null) => void
}

const Ctx = createContext<TodaySheetState | null>(null)
export const useTodaySheet = () => useContext(Ctx)

/** 「다 했다」 를 보낸 날 · 덱(`${date}:${deck}`) — 이 페이지가 살아 있는 동안 */
const DONE_SENT = new Set<string>()

const post = (action: string, body: unknown) =>
  fetch(apiUrl(`/api/today-sheet/${action}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })

export function TodaySheetProvider({ enabled, me, children }: { enabled: boolean; me: string; children: ReactNode }) {
  if (!enabled) return <>{children}</>
  return <Inner me={me}>{children}</Inner>
}

function Inner({ me, children }: { me: string; children: ReactNode }) {
  const [sheet, setSheet] = useState<TodaySheet | null>(null)
  const [progress, setProgress] = useState<Progress>(emptyProgress)
  const [done, setDone] = useState({ brief: false, review: false })
  const [open, setOpen] = useState<Deck | null>(null)
  const [deck, setDeck] = useState<Deck>("brief")
  const [posBy, setPosBy] = useState<Record<Deck, number>>({ brief: 0, review: 0 })
  const [peek, setPeek] = useState<string | null>(null)
  const wantOpen = useRef<Deck | null>(null)

  useEffect(() => {
    // 알림에서 왔다 — 시트를 바로 연다. 주소의 표시는 지운다(새로 고침 · 뒤로 가기에 다시 열리지 않게)
    const url = new URL(window.location.href)
    const t = url.searchParams.get("today")
    if (t) {
      wantOpen.current = t === "review" ? "review" : "brief"
      url.searchParams.delete("today")
      window.history.replaceState(window.history.state, "", url.toString())
    }
    let alive = true
    void fetch(apiUrl("/api/today-sheet"))
      .then((r) => (r.ok ? (r.json() as Promise<TodaySheet>) : null))
      .then((s) => {
        if (!alive || !s) return
        setSheet(s)
        setDone(s.done)
        if (wantOpen.current) {
          setDeck(wantOpen.current)
          setOpen(wantOpen.current)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const cards = useMemo(() => (sheet ? deckCards(sheet, deck, progress) : []), [sheet, deck, progress])
  const pos = Math.min(posBy[deck], Math.max(0, cards.length - 1))

  // 덱 끝(마무리 장)에 닿으면 하루 · 덱마다 한 번 알린다 — 서버가 돌려준 done 으로 맞춘다.
  // 보낸 기록은 컴포넌트 밖에 둔다: 셸이 다시 그려져 이 문맥이 새로 서도 같은 날 같은 덱을 두 번 보내지 않는다
  const date = sheet?.date ?? ""
  // 이미 끝난 덱(서버가 done 이라 한 것 · 이 화면에서 끝낸 것)은 다시 보내지 않는다. 상태는 dev 의 Fast Refresh 에도 남는다
  const doneRef = useRef(done)
  useEffect(() => {
    doneRef.current = done
  }, [done])
  const markDone = useCallback((d: Deck) => {
    if (doneRef.current[d]) return
    doneRef.current = { ...doneRef.current, [d]: true }
    setDone((x) => (x[d] ? x : { ...x, [d]: true }))
    const key = `${date}:${d}`
    if (DONE_SENT.has(key)) return
    DONE_SENT.add(key)
    void post("done", { deck: d })
      .then((r) => (r.ok ? (r.json() as Promise<{ done?: { brief: boolean; review: boolean } }>) : null))
      .then((j) => j?.done && setDone((x) => ({ brief: x.brief || j.done!.brief, review: x.review || j.done!.review })))
      .catch(() => {})
  }, [date])

  const go = useCallback(
    (delta: number) => {
      const n = pos + delta
      if (n < 0 || n >= cards.length) return
      setPeek(null)
      setPosBy((p) => ({ ...p, [deck]: n }))
    },
    [pos, cards.length, deck],
  )

  const openDeck = useCallback((d: Deck) => {
    setDeck(d)
    setPeek(null)
    setOpen(d)
  }, [])

  const close = useCallback(() => {
    setPeek(null)
    setOpen(null)
  }, [])

  const later = useCallback(() => {
    const c = cards[pos]
    if (!c || c.type === "fin") return
    setProgress((p) => ({ ...p, later: { ...p.later, [c.id]: true } }))
    // 가른 카드도 서버에는 원래 카드 id 로 — 계약에 조각 단위 「나중에」 는 없다
    void post("later", { cardId: c.type === "review" ? c.card.id : c.id }).catch(() => {})
    go(1)
  }, [cards, pos, go])

  // 카드 하나를 다 끝내면 잠깐 보여 준 뒤 다음 장으로 넘긴다 — 그 사이 사람이 다른 장으로 옮겼으면 두고 본다
  const progressRef = useRef(progress)
  useEffect(() => {
    progressRef.current = progress
  }, [progress])
  const advanceIfDone = useCallback(
    (isDone: (p: Progress) => boolean) => {
      const d = deck
      const at = pos
      window.setTimeout(() => {
        if (isDone(progressRef.current)) setPosBy((x) => (x[d] === at ? { ...x, [d]: at + 1 } : x))
      }, 520)
    },
    [deck, pos],
  )

  // 시트가 그 덱을 열어 마무리 장을 보여 줄 때만 — 빈 덱은 마무리 장 하나뿐이라, 열지도 않았는데 「다 했다」 가 나가면 안 된다
  useEffect(() => {
    if (open === deck && cards[pos]?.type === "fin") markDone(deck)
  }, [open, cards, pos, deck, markDone])

  /** 답하기(글로 올림) 또는 글 없이 닫기(resolved 「답 받았어요 · 했어요」 · dismiss 「해당 없음」) — shown 은 카드에 남는 한 줄 */
  const answer = useCallback(
    async (itemId: string, text: string, close?: "resolved" | "dismiss") => {
      const res = await (close ? post("item", { itemId, action: close }) : post("answer", { itemId, text })).catch(() => null)
      // 409 — 이미 닫힌 항목(다른 기기에서 답했다). 끝난 것으로 둔다
      if (!res?.ok && res?.status !== 409) {
        toast.error("보내지 못했어요. 다시 해 주세요")
        return
      }
      setProgress((p) => ({ ...p, answered: { ...p.answered, [itemId]: text } }))
      const c = cards[pos]
      if (c?.type === "task") advanceIfDone((p) => c.task.items.every((i) => !!p.answered[i.id]))
    },
    [cards, pos, advanceIfDone],
  )

  const pick = useCallback(
    async (card: ReviewDeckCard, choice: ReviewPick, label: string) => {
      const res = await post("review", card.pieceKeys ? { cardId: card.card.id, pick: choice, pieceKeys: card.pieceKeys } : { cardId: card.card.id, pick: choice }).catch(
        () => null,
      )
      if (!res?.ok) {
        toast.error("저장하지 못했어요. 다시 해 주세요")
        return
      }
      setPeek(null)
      setProgress((p) => ({ ...p, picked: { ...p.picked, [card.id]: label } }))
      advanceIfDone((p) => !!p.picked[card.id])
    },
    [advanceIfDone],
  )

  const split = useCallback((cardId: string) => {
    setPeek(null)
    setProgress((p) => ({ ...p, split: { ...p.split, [cardId]: true } }))
  }, [])

  const value = useMemo<TodaySheetState>(
    () => ({ me, sheet, progress, done, open, deck, pos, cards, peek, openDeck, close, go, later, answer, pick, split, setPeek }),
    [me, sheet, progress, done, open, deck, pos, cards, peek, openDeck, close, go, later, answer, pick, split],
  )
  return (
    <Ctx.Provider value={value}>
      {children}
      <TodaySheetView />
    </Ctx.Provider>
  )
}
