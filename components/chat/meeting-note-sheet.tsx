"use client"

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, Cancel01Icon, Image01Icon, PlusSignIcon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
// CRM 의 「한 번에 하나씩 묻는 칸」 — 가져다 쓰기만 한다(맞춤 화면 경로는 고치지 않는다)
import { Step } from "@/components/crm/step"
import { useMediaQuery } from "@/hooks/use-media-query"
import { apiUrl } from "@/lib/base-path"
import { ATTACH_MAX } from "@/lib/file-access"
import { PHONE_TOUCH_QUERY } from "@/lib/keyboard-viewport"
import { isLargeUpload } from "@/lib/large-upload/rules"
import { startLargeUpload } from "@/lib/large-upload/client"
import { formatMeetingNote, meetingWhenLabel } from "@/lib/meeting-note-format"
import { MEETING_FILES_MAX, MEETING_KINDS, MEETING_KIND_LABEL, MeetingNoteInputSchema, isExternalKind, type MeetingKind } from "@/lib/schemas/meeting-note"
import { cn } from "@/lib/utils"

/** ＋ 메뉴 「회의록」 이 여는 자리 — 방(과 업무 스레드)마다 다르다 */
export interface MeetingNoteTarget {
  roomId: string
  taskId?: string | null
  /** 1:1 · 단톡 — 파일을 참여자만 보는 것으로 올린다(scope=private), 첨부는 ATTACH_MAX 개까지 */
  people?: boolean
  /** 나 — 사내 참석자에 처음부터 넣는다 */
  meId?: string
  /** 올린 뒤 — 방 목록을 바로 다시 읽는다(없으면 다음 폴링이 가져온다) */
  onPosted?: () => void
}

interface AgendaDraft {
  key: number
  owner: string | null
  title: string
  notes: string
}
interface UploadedDraft {
  id: string
  name: string
  photo: boolean
}

const seoulToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)
/** 「시간」 을 켤 때 처음 채우는 시작 — 지금(서울)을 30분 단위로 내린 시각 */
const seoulNowHalfHour = () => {
  const m = Math.floor(((Date.now() / 60_000 + 9 * 60) % 1440) / 30) * 30
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
}
/** "10:30" + 1시간 — 자정을 넘기면 끝을 비운다 */
const plusHour = (t: string) => {
  const h = Number(t.slice(0, 2)) + 1
  return h > 23 ? "" : `${String(h).padStart(2, "0")}${t.slice(2)}`
}
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.replace(/^\s*[-·•]\s*/, "").trim())
    .filter(Boolean)

const STEPS = [1, 2, 3, 4, 5, 6] as const
type StepNo = (typeof STEPS)[number]

let agendaSeq = 0
const newAgenda = (owner: string | null = null): AgendaDraft => ({ key: ++agendaSeq, owner, title: "", notes: "" })

/**
 * 회의록 시트 — 채팅 ＋ 메뉴에서 연다(설계 omnis-reports/meeting-notes-form-design-261209.md §3-2).
 * ① 자리 → ② 언제 → ③ 어디서 → ④ 누가 → ⑤ 제목 · 안건 → ⑥ 사진 · 자료 → ⑦ 미리보기. 처음엔 ①만 보이고, 한 단계를 마치면 다음 단계가 아래에 열린다.
 * 마친 단계는 한 줄 요약으로 접혀 남고 누르면 다시 펼친다. ① · ⑤ 는 꼭 채우고 ② · ③ · ④ · ⑥ 은 건너뛸 수 있다. 미리보기와 올리기는 ⑤까지 마친 뒤에 나온다.
 * ② 는 날짜와 「시간」 스위치 — 끄면(기본) 종일, 켜면 시작 · 끝 칸이 나온다.
 * 제목은 ⑤ 안건 위에 둔다 — 무엇을 이야기했는지 정한 자리에서 이름을 붙이고, ① 종류와 겹치지 않게 종류로 미리 채우지 않는다.
 * 올리면 그 방의 글 한 개가 된다(POST /api/meeting-notes). PC 는 가운데 창, 터치 폰은 ＋ 시트와 같은 아래 서랍.
 * 유리는 크롬(바깥 판 · 머리 · 아래 단추 줄)에만, 칸이 놓인 속은 불투명 바탕이다.
 */
export function MeetingNoteSheet({
  open,
  onOpenChange,
  target,
  users,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: MeetingNoteTarget
  users: { id: string; name: string }[]
}) {
  const phone = useMediaQuery(PHONE_TOUCH_QUERY)
  const body = <MeetingNoteForm target={target} users={users} autoFocus={!phone} onDone={() => onOpenChange(false)} />

  if (phone) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange} repositionInputs={false} noBodyStyles>
        <DrawerContent
          data-meeting-sheet
          aria-describedby={undefined}
          overlayClassName="bg-black/40 supports-backdrop-filter:backdrop-blur-none"
          className="glass max-h-[92dvh] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
        >
          <DrawerTitle className="px-4 pt-2 pb-1 text-[16px] font-semibold">회의록</DrawerTitle>
          {body}
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-meeting-sheet
        aria-describedby={undefined}
        className="glass flex max-h-[88vh] w-[calc(var(--app-vw,100vw)-1.5rem)] max-w-lg flex-col gap-0 overflow-hidden rounded-2xl p-0"
      >
        <DialogTitle className="px-5 pt-4 pb-2 text-[16px] font-semibold">회의록</DialogTitle>
        {body}
      </DialogContent>
    </Dialog>
  )
}

function MeetingNoteForm({ target, users, autoFocus, onDone }: { target: MeetingNoteTarget; users: { id: string; name: string }[]; autoFocus: boolean; onDone: () => void }) {
  const [kind, setKind] = useState<MeetingKind | null>(null)
  const [title, setTitle] = useState("")
  const [date, setDate] = useState(seoulToday)
  // 「시간」 스위치 — 끄면(기본) 종일, 켜면 시작 · 끝 칸이 나온다
  const [timed, setTimed] = useState(false)
  const [startTime, setStartTime] = useState("")
  const [endTime, setEndTime] = useState("")
  const [place, setPlace] = useState("")
  const [orgText, setOrgText] = useState("")
  // 나는 처음부터 참석자 — 사람 목록(/api/users)이 늦게 와도 빠지지 않게 목록과 상관없이 넣는다
  const [inside, setInside] = useState<string[]>(() => (target.meId ? [target.meId] : []))
  const [outside, setOutside] = useState<{ name: string; affiliation: string }[]>([])
  const [outName, setOutName] = useState("")
  const [outAff, setOutAff] = useState("")
  const [agenda, setAgenda] = useState<AgendaDraft[]>(() => [newAgenda()])
  const [takeaways, setTakeaways] = useState("")
  const [files, setFiles] = useState<UploadedDraft[]>([])
  const [uploading, setUploading] = useState(0)
  const [posting, setPosting] = useState(false)
  const photoRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? ""
  const external = kind ? isExternalKind(kind) : false
  const filesMax = target.people ? ATTACH_MAX : MEETING_FILES_MAX

  // 시간을 켰을 때만 시각을 보낸다. 끝이 시작과 같으면(폰 시각 칸은 누르기만 해도 지금 시각이 들어간다) 끝 없이 시작만 남긴다
  const start = timed && startTime ? startTime : null
  const end = start && endTime && endTime !== start ? endTime : null
  const endBad = !!(start && end && end < start)
  const input = {
    kind: kind ?? "internal",
    title,
    date,
    startTime: start,
    endTime: end,
    place: place || null,
    orgText: external ? orgText || null : null,
    attendees: [...inside.map((userId) => ({ userId })), ...outside.map((o) => ({ name: o.name, affiliation: o.affiliation || null }))],
    agenda: agenda
      .filter((a) => a.title.trim())
      .map((a) => ({ ownerUserId: kind === "internal" && a.owner && inside.includes(a.owner) ? a.owner : null, title: a.title, notes: lines(a.notes) })),
    takeaways: external ? takeaways || null : null,
  }
  const parsed = MeetingNoteInputSchema.safeParse(input)

  // 한 단계씩 — 마친(건너뛴) 단계는 한 줄로 접히고, 누르면 다시 펼친다. 1 · 5 는 꼭 채우고 2 · 3 · 4 · 6 은 건너뛸 수 있다
  const [done, setDone] = useState<ReadonlySet<StepNo>>(() => new Set())
  const [editing, setEditing] = useState<StepNo | null>(null)
  const current = STEPS.find((n) => !done.has(n)) ?? null
  const showPreview = [1, 2, 3, 4, 5].every((n) => done.has(n as StepNo))
  const bodyRef = useRef<HTMLDivElement>(null)

  const valid: Record<StepNo, boolean> = {
    1: kind !== null,
    2: /^\d{4}-\d{2}-\d{2}$/.test(date) && (!timed || (TIME_RE.test(startTime) && !endBad)),
    3: true,
    4: true,
    5: title.trim().length > 0 && input.agenda.length > 0,
    6: uploading === 0,
  }

  function finish(n: StepNo) {
    setDone((d) => new Set(d).add(n))
    setEditing(null)
  }

  // 새로 열린 단계(또는 미리보기)를 속 화면 안으로 데려온다
  const focusKey = editing ?? (showPreview && current === null ? "preview" : current)
  useEffect(() => {
    const t = setTimeout(() => {
      bodyRef.current?.querySelector(`[data-meeting-step="${focusKey}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    }, 60)
    return () => clearTimeout(t)
  }, [focusKey])

  function pickKind(k: MeetingKind) {
    setKind(k)
    finish(1)
  }

  function toggleTimed(on: boolean) {
    setTimed(on)
    if (on && !startTime) {
      const s = seoulNowHalfHour()
      setStartTime(s)
      setEndTime(plusHour(s))
    }
  }
  // 시작을 끝보다 늦게 옮기면 끝을 한 시간 뒤로 따라 옮긴다
  function changeStart(v: string) {
    setStartTime(v)
    if (TIME_RE.test(v) && endTime && endTime <= v) setEndTime(plusHour(v))
  }

  const summary: Record<StepNo, string> = {
    1: kind ? MEETING_KIND_LABEL[kind] : "",
    2: meetingWhenLabel(date, start, end),
    3: [place, external ? orgText : ""].filter(Boolean).join(" · ") || "건너뜀",
    4: [...inside.map(nameOf), ...outside.map((o) => o.name)].filter(Boolean).join(", ") || "건너뜀",
    5: [title, input.agenda.length ? `${input.agenda[0].title}${input.agenda.length > 1 ? ` 외 ${input.agenda.length - 1}건` : ""}` : ""].filter(Boolean).join(" · "),
    6: files.length ? files.map((f) => f.name).join(", ") : "건너뜀",
  }
  /** 이 단계를 펼쳐 둘까 — 지금 차례이거나, 고치려고 다시 연 단계 */
  const expanded = (n: StepNo) => n === current || editing === n
  const reached = (n: StepNo) => done.has(n) || n === current

  function addOutside() {
    const name = outName.trim()
    if (!name) return
    setOutside((o) => [...o, { name, affiliation: outAff.trim() }])
    setOutName("")
    setOutAff("")
  }

  async function upload(list: FileList | null, photo: boolean) {
    const picked = Array.from(list ?? []).slice(0, Math.max(0, filesMax - files.length - uploading))
    if (!picked.length) {
      if (list?.length) toast.error(`파일은 ${filesMax}개까지 붙일 수 있어요`)
      return
    }
    setUploading((n) => n + picked.length)
    for (const f of picked) {
      try {
        let id: string
        if (isLargeUpload(f.size)) {
          id = (await startLargeUpload(f, target.people ? { scope: "private" } : {})).id
        } else {
          const form = new FormData()
          form.append("file", f)
          if (target.people) form.append("scope", "private")
          const res = await fetch(apiUrl("/api/files"), { method: "POST", body: form })
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error ?? `「${f.name}」 을 올리지 못했습니다`)
          id = data.id
        }
        setFiles((x) => [...x, { id, name: f.name, photo: photo || f.type.startsWith("image/") }])
      } catch (e) {
        toast.error(e instanceof Error ? e.message : `「${f.name}」 을 올리지 못했습니다`)
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  async function post() {
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "회의록을 확인해 주세요")
      return
    }
    setPosting(true)
    try {
      const res = await fetch(apiUrl("/api/meeting-notes"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId: target.roomId, taskId: target.taskId ?? null, note: parsed.data, fileIds: files.map((f) => f.id) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? "회의록을 올리지 못했습니다")
      toast.success("회의록을 올렸어요")
      target.onPosted?.()
      onDone()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "회의록을 올리지 못했습니다")
    } finally {
      setPosting(false)
    }
  }

  return (
    <>
      {/* 속 — 불투명 바탕. 유리는 바깥 판과 머리 · 아래 줄만 */}
      <div ref={bodyRef} data-meeting-body className="mx-2 min-h-0 flex-1 overflow-x-hidden overflow-y-auto rounded-xl bg-background px-3.5 py-4">
        <div className="flex min-w-0 flex-col gap-5">
          {reached(1) && !expanded(1) && <Folded n={1} label="① 어떤 자리였나요?" text={summary[1]} onOpen={() => setEditing(1)} />}
          <Step show={expanded(1)} label="① 어떤 자리였나요?">
            <div data-meeting-step="1" className="grid grid-cols-2 gap-2">
              {MEETING_KINDS.map((k) => (
                <Pill key={k} data-meeting-kind={k} pressed={kind === k} onClick={() => pickKind(k)}>
                  {MEETING_KIND_LABEL[k]}
                </Pill>
              ))}
            </div>
          </Step>

          {reached(2) && !expanded(2) && <Folded n={2} label="② 언제였나요?" text={summary[2]} onOpen={() => setEditing(2)} />}
          <Step show={expanded(2)} label="② 언제였나요?" hint={<SkipButton onClick={() => finish(2)} />}>
            <div data-meeting-step="2" className="flex min-w-0 flex-col gap-2.5">
              <Field label="날짜">
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="날짜" className={DATE_INPUT} />
              </Field>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-md border px-3">
                <span className="text-[14px]">시간</span>
                <span className="flex items-center gap-2.5">
                  {!timed && <span className="text-[13px] text-muted-foreground">종일</span>}
                  <Switch checked={timed} onCheckedChange={toggleTimed} aria-label="시간" data-meeting-timed />
                </span>
              </label>
              {timed && (
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
                  <Field label="시작">
                    <Input type="time" value={startTime} onChange={(e) => changeStart(e.target.value)} aria-label="시작 시각" aria-invalid={!TIME_RE.test(startTime) || undefined} className={DATE_INPUT} />
                  </Field>
                  <span className="pb-3 text-muted-foreground">~</span>
                  <Field label="끝">
                    <Input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} aria-label="끝 시각" aria-invalid={endBad || undefined} className={DATE_INPUT} />
                  </Field>
                </div>
              )}
              <NextButton disabled={!valid[2]} onClick={() => finish(2)} />
            </div>
          </Step>

          {reached(3) && !expanded(3) && <Folded n={3} label="③ 어디서였나요?" text={summary[3]} onOpen={() => setEditing(3)} />}
          <Step show={expanded(3)} autoFocus={autoFocus} label="③ 어디서였나요?" hint={<SkipButton onClick={() => finish(3)} />}>
            <div data-meeting-step="3" className="flex min-w-0 flex-col gap-2.5">
              <Field label="장소">
                <Input value={place} onChange={(e) => setPlace(e.target.value)} aria-label="장소" maxLength={100} className="h-[44px]" />
              </Field>
              {external && (
                <Field label="상대 기관">
                  <Input value={orgText} onChange={(e) => setOrgText(e.target.value)} aria-label="상대 기관" maxLength={100} className="h-[44px]" />
                </Field>
              )}
              <NextButton disabled={!valid[3]} onClick={() => finish(3)} />
            </div>
          </Step>

          {reached(4) && !expanded(4) && <Folded n={4} label="④ 누가 있었나요?" text={summary[4]} onOpen={() => setEditing(4)} />}
          <Step show={expanded(4)} label="④ 누가 있었나요?" hint={<SkipButton onClick={() => finish(4)} />}>
            <div data-meeting-step="4" className="flex min-w-0 flex-col gap-2.5">
              {users.length > 0 && (
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="사내 참석자">
                  {users.map((u) => (
                    <Pill
                      key={u.id}
                      small
                      data-meeting-person={u.name}
                      pressed={inside.includes(u.id)}
                      onClick={() => setInside((s) => (s.includes(u.id) ? s.filter((x) => x !== u.id) : [...s, u.id]))}
                    >
                      {u.name}
                    </Pill>
                  ))}
                </div>
              )}
              {outside.length > 0 && (
                <div className="flex flex-wrap gap-1.5" aria-label="외부 참석자">
                  {outside.map((o, i) => (
                    <Chip key={`${o.name}-${i}`} onRemove={() => setOutside((x) => x.filter((_, j) => j !== i))} removeLabel={`${o.name} 빼기`}>
                      {o.affiliation ? `${o.name} · ${o.affiliation}` : o.name}
                    </Chip>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                <Field label="외부 참석자">
                  <Input value={outName} onChange={(e) => setOutName(e.target.value)} aria-label="외부 참석자 이름" placeholder="이름" maxLength={40} className="h-[44px]"
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); addOutside() } }} />
                </Field>
                <Field label="소속">
                  <Input value={outAff} onChange={(e) => setOutAff(e.target.value)} aria-label="외부 참석자 소속" maxLength={60} className="h-[44px]"
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); addOutside() } }} />
                </Field>
                <Button type="button" variant="outline" size="icon" aria-label="외부 참석자 더하기" className="size-[44px]" disabled={!outName.trim()} onClick={addOutside}>
                  <HugeiconsIcon icon={PlusSignIcon} size={16} />
                </Button>
              </div>
              <NextButton disabled={!valid[4]} onClick={() => finish(4)} />
            </div>
          </Step>

          {reached(5) && !expanded(5) && <Folded n={5} label="⑤ 무슨 이야기를 했나요?" text={summary[5]} onOpen={() => setEditing(5)} />}
          <Step show={expanded(5)} autoFocus={autoFocus} label="⑤ 무슨 이야기를 했나요?">
            <div data-meeting-step="5" className="flex min-w-0 flex-col gap-3">
              <Field label="제목">
                <Input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="제목" maxLength={120} className="h-[44px]" />
              </Field>
              {agenda.map((a, i) => (
                <div key={a.key} data-meeting-agenda={i} className="flex flex-col gap-1.5 rounded-xl border p-2.5">
                  <div className="flex items-center gap-2">
                    <span className="w-5 shrink-0 text-center text-[13px] font-medium text-muted-foreground">{i + 1}</span>
                    <Input value={a.title} onChange={(e) => setAgenda((x) => x.map((y) => (y.key === a.key ? { ...y, title: e.target.value } : y)))}
                      aria-label={`안건 ${i + 1}`} placeholder="안건" maxLength={120} className="h-[44px]" />
                    {agenda.length > 1 && (
                      <Button type="button" variant="ghost" size="icon" aria-label={`안건 ${i + 1} 빼기`} onClick={() => setAgenda((x) => x.filter((y) => y.key !== a.key))}>
                        <HugeiconsIcon icon={Cancel01Icon} size={14} />
                      </Button>
                    )}
                  </div>
                  {kind === "internal" && inside.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pl-7" role="group" aria-label={`안건 ${i + 1} 담당`}>
                      {inside.map((id) => (
                        <Pill key={id} small pressed={a.owner === id}
                          onClick={() => setAgenda((x) => x.map((y) => (y.key === a.key ? { ...y, owner: y.owner === id ? null : id } : y)))}>
                          {nameOf(id)}
                        </Pill>
                      ))}
                    </div>
                  )}
                  <Textarea value={a.notes} onChange={(e) => setAgenda((x) => x.map((y) => (y.key === a.key ? { ...y, notes: e.target.value } : y)))}
                    aria-label={`안건 ${i + 1} 메모`} placeholder="메모" rows={2} className="ml-7 w-[calc(100%-1.75rem)] min-h-14 text-[14px]" />
                </div>
              ))}
              <Button type="button" variant="outline" className="self-start" disabled={agenda.length >= 30}
                onClick={() => setAgenda((x) => [...x, newAgenda(x[x.length - 1]?.owner ?? null)])}>
                <HugeiconsIcon icon={PlusSignIcon} size={14} /> 안건 더하기
              </Button>
              {external && (
                <Field label="참고할 점">
                  <Textarea value={takeaways} onChange={(e) => setTakeaways(e.target.value)} aria-label="참고할 점" rows={2} maxLength={2000} className="text-[14px]" />
                </Field>
              )}
              <NextButton disabled={!valid[5]} onClick={() => finish(5)} />
            </div>
          </Step>

          {reached(6) && !expanded(6) && <Folded n={6} label="⑥ 사진 · 자료" text={summary[6]} onOpen={() => setEditing(6)} />}
          <Step show={expanded(6)} label="⑥ 사진 · 자료" hint={<SkipButton onClick={() => finish(6)} />}>
            <div data-meeting-step="6" className="flex flex-col gap-2">
              <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" data-meeting-photo-input onChange={(e) => { void upload(e.target.files, true); e.target.value = "" }} />
              <input ref={fileRef} type="file" multiple className="hidden" data-meeting-file-input onChange={(e) => { void upload(e.target.files, false); e.target.value = "" }} />
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="h-[44px]" disabled={files.length + uploading >= filesMax} onClick={() => photoRef.current?.click()}>
                  <HugeiconsIcon icon={Image01Icon} size={16} /> 사진
                </Button>
                <Button type="button" variant="outline" className="h-[44px]" disabled={files.length + uploading >= filesMax} onClick={() => fileRef.current?.click()}>
                  <HugeiconsIcon icon={Attachment01Icon} size={16} /> 파일 · 녹음
                </Button>
                {uploading > 0 && <Spinner className="self-center" />}
              </div>
              {files.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {files.map((f) => (
                    <Chip key={f.id} data-meeting-file={f.name} onRemove={() => setFiles((x) => x.filter((y) => y.id !== f.id))} removeLabel={`${f.name} 빼기`}>
                      <HugeiconsIcon icon={f.photo ? Image01Icon : Attachment01Icon} size={12} className="shrink-0" />
                      <span className="max-w-40 truncate">{f.name}</span>
                    </Chip>
                  ))}
                </div>
              )}
              <NextButton disabled={!valid[6]} onClick={() => finish(6)} />
            </div>
          </Step>

          <Step show={showPreview} label="⑦ 이대로 올릴까요?">
            <div data-meeting-step="preview" data-meeting-preview className="max-h-72 overflow-y-auto rounded-xl border bg-muted/30 px-3 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap">
              {parsed.success ? formatMeetingNote(parsed.data, { nameOf }) : parsed.error.issues[0]?.message}
            </div>
          </Step>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 px-4 py-3">
        <Button type="button" variant="ghost" className="h-[44px]" onClick={onDone}>
          닫기
        </Button>
        {showPreview && (
          <Button type="button" data-meeting-post className="h-[44px] px-6" disabled={!parsed.success || posting || uploading > 0} onClick={post}>
            {posting && <Spinner />}
            올리기
          </Button>
        )}
      </div>
    </>
  )
}

/**
 * 폰 사파리의 date · time 칸은 기본 모양(appearance)이 글자 폭만큼 최소 너비를 잡아 칸 밖으로 넘친다 — 모양을 풀고 최소 너비를 0 으로.
 * 값 글자는 왼쪽에 붙인다(풀면 가운데로 간다).
 */
const DATE_INPUT = "block h-[44px] min-w-0 w-full max-w-full appearance-none text-left [&::-webkit-date-and-time-value]:min-h-[1.5em] [&::-webkit-date-and-time-value]:text-left"

/** 칸 이름 — 칸 위에 짧은 명사 하나. 값을 채워도 무슨 칸인지 남는다(자리표시 글자는 채우면 사라진다) */
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-[12px] text-muted-foreground" aria-hidden>
        {label}
      </span>
      {children}
    </div>
  )
}

/** 마친 단계 — 한 줄로 접혀 남는다. 누르면 다시 펼친다 */
function Folded({ n, label, text, onOpen }: { n: StepNo; label: string; text: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-meeting-folded={n}
      onClick={onOpen}
      className="-mx-1 flex min-h-[44px] items-center gap-2 rounded-lg px-1 py-1 text-left transition-colors hover:bg-muted/50"
    >
      <span className="shrink-0 text-[12px] font-medium text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate text-[13.5px]">{text}</span>
    </button>
  )
}

/** 다음 — 손가락으로 누르기 넉넉하게 44px 높이(폰은 글자 크기 기준이 13px 이라 rem(h-[44px])이 아니라 px 로 준다). 폰 폭에서는 가로 꽉 차는 주 단추, 넓은 화면에서는 오른쪽 */
function NextButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" data-meeting-next className="mt-1 h-[44px] w-full text-[15px] sm:w-auto sm:min-w-28 sm:self-end" disabled={disabled} onClick={onClick}>
      다음
    </Button>
  )
}

function SkipButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" data-meeting-skip onClick={onClick} className="-my-2 px-1 py-2 underline underline-offset-2 hover:text-foreground">
      건너뛰기
    </button>
  )
}

function Pill({ pressed, small, children, className, ...rest }: { pressed: boolean; small?: boolean; children: ReactNode } & Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        "rounded-full border text-left transition-colors",
        small ? "px-3 py-1 text-[13px]" : "min-h-[44px] px-3.5 py-2 text-[14px] font-medium",
        pressed ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted/60",
        className
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

function Chip({ children, onRemove, removeLabel, ...rest }: { children: ReactNode; onRemove: () => void; removeLabel: string } & ComponentProps<"span">) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border bg-muted/40 py-0.5 pr-0.5 pl-2.5 text-[12.5px]" {...rest}>
      {children}
      <button type="button" aria-label={removeLabel} onClick={onRemove} className="rounded-full p-1 hover:bg-muted">
        <HugeiconsIcon icon={Cancel01Icon} size={11} />
      </button>
    </span>
  )
}
