"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
// CRM 의 「한 번에 하나씩 묻는 칸」 — 가져다 쓰기만 한다(맞춤 화면 경로는 고치지 않는다)
import { Step } from "@/components/crm/step"
import { DEADLINE_WORDS, composeTaskCommand, type TaskDeadline } from "@/lib/task-command"
import { Folded, NextButton, Pill, SkipButton, StepSheet, StepSheetBody, StepSheetFooter } from "./step-sheet"

const STEPS = [1, 2, 3, 4] as const
type StepNo = (typeof STEPS)[number]

interface TaskOption {
  id: string
  name: string
  slug: string
  status?: string
}

/**
 * ＋ 메뉴 「업무 지시」 — 한 단계씩 묻는 폼. ① 무엇을 → ② 누구에게 → ③ 언제까지 → ④ 결과물 · 관련 → ⑤ 미리보기.
 * ① · ② 는 꼭 채우고(업무 카드는 제목 · 담당 없이 만들 수 없다) ③ · ④ 는 건너뛸 수 있다. 미리보기와 보내기는 ④까지 마친 뒤에 나온다.
 * 보내기는 업무를 직접 만들지 않는다 — 답을 `/업무 …` 한 줄(lib/task-command.ts)로 만들어 입력창에서 보낸 것과 똑같이 보낸다.
 * 그 뒤는 채팅의 /업무 길 그대로다(업무 등록 창 → AI 자동완성 → POST /api/tasks · 알림 · 채팅 글). 그래서 `/업무 …` 를 직접 쓴 것과 결과가 같다.
 */
export function TaskFormSheet({
  open,
  onOpenChange,
  users,
  tasks,
  memberIds,
  loadingUsers,
  initialWhat,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  users: { id: string; name: string }[]
  /** 이 방 참여자 — 주면 담당 고르기에서 먼저 보인다. 전사방은 비운다 */
  memberIds?: string[]
  /** 방 밖 사람을 받는 중 — 참여자는 이미 보인다 */
  loadingUsers?: boolean
  tasks: TaskOption[]
  /** 입력창에 쓰던 글 — 「무엇을」 의 처음 값 */
  initialWhat: string
  /** 만든 `/업무 …` 글을 입력창의 보내기와 같은 길로 보낸다. 실패하면 던진다 — 시트를 닫지 않는다 */
  onSubmit: (raw: string) => Promise<void>
}) {
  return (
    <StepSheet open={open} onOpenChange={onOpenChange} title="업무 지시" marker="data-task-sheet">
      {({ phone }) => <TaskForm users={users} tasks={tasks} memberIds={memberIds} loadingUsers={loadingUsers} initialWhat={initialWhat} autoFocus={!phone} onSubmit={onSubmit} onDone={() => onOpenChange(false)} />}
    </StepSheet>
  )
}

function TaskForm({
  users,
  tasks,
  memberIds,
  loadingUsers,
  initialWhat,
  autoFocus,
  onSubmit,
  onDone,
}: {
  users: { id: string; name: string }[]
  memberIds?: string[]
  loadingUsers?: boolean
  tasks: TaskOption[]
  initialWhat: string
  autoFocus: boolean
  onSubmit: (raw: string) => Promise<void>
  onDone: () => void
}) {
  const [what, setWhat] = useState(initialWhat)
  const [owners, setOwners] = useState<string[]>([])
  const [deadline, setDeadline] = useState<TaskDeadline>(null)
  const [result, setResult] = useState("")
  const [client, setClient] = useState("")
  const [related, setRelated] = useState<string | null>(null)
  const [taskQuery, setTaskQuery] = useState("")
  const [sending, setSending] = useState(false)

  const [done, setDone] = useState<ReadonlySet<StepNo>>(() => new Set())
  const [editing, setEditing] = useState<StepNo | null>(null)
  const current = STEPS.find((n) => !done.has(n)) ?? null
  const showPreview = STEPS.every((n) => done.has(n))
  const bodyRef = useRef<HTMLDivElement>(null)

  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? ""
  const raw = composeTaskCommand({
    what,
    owners: owners.map(nameOf).filter(Boolean),
    deadline,
    result,
    client,
    relatedSlug: related,
  })
  const valid: Record<StepNo, boolean> = { 1: what.trim().length > 0, 2: owners.length > 0, 3: true, 4: true }
  const ready = valid[1] && valid[2]

  function finish(n: StepNo) {
    setDone((d) => new Set(d).add(n))
    setEditing(null)
  }
  const expanded = (n: StepNo) => n === current || editing === n
  const reached = (n: StepNo) => done.has(n) || n === current

  const focusKey = editing ?? (showPreview ? "preview" : current)
  useEffect(() => {
    const t = setTimeout(() => {
      bodyRef.current?.querySelector(`[data-task-step="${focusKey}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    }, 60)
    return () => clearTimeout(t)
  }, [focusKey])

  // 관련 업무 — 진행 중을 먼저, 찾는 말이 있으면 이름 · 슬러그로 거른다. 많아도 여덟 개만 보인다
  const taskChoices = useMemo(() => {
    const q = taskQuery.trim().toLowerCase()
    const pool = q ? tasks.filter((t) => t.name.toLowerCase().includes(q) || t.slug.toLowerCase().includes(q)) : tasks
    return [...pool].sort((a, b) => Number(a.status === "DONE") - Number(b.status === "DONE")).slice(0, 8)
  }, [tasks, taskQuery])
  // 담당 — 이 방 참여자를 먼저, 방 밖 사람은 그 아래
  const inRoom = memberIds ? users.filter((u) => memberIds.includes(u.id)) : users
  const outside = memberIds ? users.filter((u) => !memberIds.includes(u.id)) : []
  const person = (u: { id: string; name: string }) => (
    <Pill
      key={u.id}
      small
      data-task-person={u.name}
      pressed={owners.includes(u.id)}
      onClick={() => setOwners((s) => (s.includes(u.id) ? s.filter((x) => x !== u.id) : [...s, u.id]))}
    >
      {u.name}
    </Pill>
  )
  const relatedName = related ? (tasks.find((t) => t.slug === related)?.name ?? related) : ""

  const deadlineText = !deadline ? "건너뜀" : "word" in deadline ? deadline.word : deadline.date
  const summary: Record<StepNo, string> = {
    1: what.replace(/\s+/g, " ").trim(),
    2: owners.map(nameOf).filter(Boolean).join(", "),
    3: deadlineText,
    4: [result && `결과물 ${result}`, client && `거래처 ${client}`, relatedName && `#${relatedName}`].filter(Boolean).join(" · ") || "건너뜀",
  }

  async function send() {
    if (!ready) return
    setSending(true)
    try {
      await onSubmit(raw)
      onDone()
    } catch {
      // 보내는 쪽(입력창 onSend)이 알린다 — 시트를 닫지 않고 그대로 둔다
    } finally {
      setSending(false)
    }
  }

  return (
    <>
      <StepSheetBody bodyRef={bodyRef} data-task-body>
        {reached(1) && !expanded(1) && <Folded n={1} label="① 무엇을 할까요?" text={summary[1]} onOpen={() => setEditing(1)} />}
        <Step show={expanded(1)} autoFocus={autoFocus} label="① 무엇을 할까요?">
          <div data-task-step="1" className="flex flex-col gap-2">
            <Textarea value={what} onChange={(e) => setWhat(e.target.value)} aria-label="할 일" placeholder="할 일" rows={2} maxLength={1000} className="min-h-16 text-[14px]" />
            <NextButton disabled={!valid[1]} onClick={() => finish(1)} />
          </div>
        </Step>

        {reached(2) && !expanded(2) && <Folded n={2} label="② 누구에게 맡길까요?" text={summary[2]} onOpen={() => setEditing(2)} />}
        <Step show={expanded(2)} autoFocus={autoFocus} label="② 누구에게 맡길까요?">
          <div data-task-step="2" className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={memberIds ? "담당 — 이 방" : "담당"}>
              {inRoom.map(person)}
            </div>
            {memberIds && (outside.length > 0 || loadingUsers) && (
              <div className="flex flex-col gap-1.5 border-t pt-2">
                <span className="text-[12px] text-muted-foreground">방 밖</span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="담당 — 방 밖" aria-busy={loadingUsers}>
                  {outside.map(person)}
                  {loadingUsers && [0, 1, 2].map((i) => <Skeleton key={i} className="h-7 w-16 rounded-full" />)}
                </div>
              </div>
            )}
            <NextButton disabled={!valid[2]} onClick={() => finish(2)} />
          </div>
        </Step>

        {reached(3) && !expanded(3) && <Folded n={3} label="③ 언제까지요?" text={summary[3]} onOpen={() => setEditing(3)} />}
        <Step show={expanded(3)} autoFocus={autoFocus} label="③ 언제까지요?" hint={<SkipButton onClick={() => { setDeadline(null); finish(3) }} />}>
          <div data-task-step="3" className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="마감">
              {DEADLINE_WORDS.map((w) => (
                <Pill key={w} small data-task-deadline={w} pressed={!!deadline && "word" in deadline && deadline.word === w}
                  onClick={() => setDeadline((d) => (d && "word" in d && d.word === w ? null : { word: w }))}>
                  {w}
                </Pill>
              ))}
            </div>
            <Input type="date" aria-label="마감일" value={deadline && "date" in deadline ? deadline.date : ""}
              onChange={(e) => setDeadline(e.target.value ? { date: e.target.value } : null)} />
            <NextButton disabled={!deadline} onClick={() => finish(3)} />
          </div>
        </Step>

        {reached(4) && !expanded(4) && <Folded n={4} label="④ 결과물 · 관련" text={summary[4]} onOpen={() => setEditing(4)} />}
        <Step show={expanded(4)} autoFocus={autoFocus} label="④ 결과물 · 관련" hint={<SkipButton onClick={() => finish(4)} />}>
          <div data-task-step="4" className="flex flex-col gap-2">
            <Input value={result} onChange={(e) => setResult(e.target.value)} aria-label="결과물" placeholder="결과물" maxLength={120} />
            <Input value={client} onChange={(e) => setClient(e.target.value)} aria-label="거래처" placeholder="거래처" maxLength={80} />
            {tasks.length > 0 && (
              <>
                {tasks.length > 8 && <Input value={taskQuery} onChange={(e) => setTaskQuery(e.target.value)} aria-label="관련 업무 찾기" placeholder="관련 업무" />}
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="관련 업무">
                  {taskChoices.map((t) => (
                    <Pill key={t.id} small data-task-related={t.slug} pressed={related === t.slug} className="max-w-full truncate"
                      onClick={() => setRelated((r) => (r === t.slug ? null : t.slug))}>
                      {t.name}
                    </Pill>
                  ))}
                </div>
              </>
            )}
            <NextButton disabled={false} onClick={() => finish(4)} />
          </div>
        </Step>

        <Step show={showPreview} label="⑤ 이대로 보낼까요?">
          <div data-task-step="preview" data-task-preview className="rounded-xl border bg-muted/30 px-3 py-2.5 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap">
            {raw}
          </div>
        </Step>
      </StepSheetBody>

      <StepSheetFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          닫기
        </Button>
        {showPreview && (
          <Button type="button" data-task-send disabled={!ready || sending} onClick={send}>
            {sending && <Spinner />}
            보내기
          </Button>
        )}
      </StepSheetFooter>
    </>
  )
}
