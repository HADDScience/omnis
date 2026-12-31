"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Attachment01Icon, Cancel01Icon, Image01Icon, PlusSignIcon } from "@hugeicons/core-free-icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Step } from "@/components/crm/step"
import { apiUrl } from "@/lib/base-path"
import { startLargeUpload } from "@/lib/large-upload/client"
import { isLargeUpload } from "@/lib/large-upload/rules"
import {
  WEEKLY_ITEMS_MAX, WEEKLY_NAME_MAX, WEEKLY_NOTE_MAX, WEEKLY_REMARKS_MAX, WEEKLY_STATUSES, WEEKLY_STATUS_LABEL, WeeklyFormSchema,
} from "@/lib/schemas/weekly-report"
import { clearWeeklyDraft, readWeeklyDraft, writeWeeklyDraft, type WeeklyDraft, type WeeklyFile, type WeeklyPlanRow, type WeeklyRow } from "@/lib/weekly-draft"
import { formatWeeklyReport } from "@/lib/weekly-report-format"
import type { WeeklyPrefill } from "@/lib/weekly-report-submit"
import { weekLabel } from "@/lib/weekly-report-week"
import { Chip, Folded, NextButton, Pill, SkipButton, StepSheet, StepSheetBody, StepSheetFooter } from "./step-sheet"

/** 시트를 여는 자리. roomId 가 없으면(보고서 화면에서 올린 글이 없는 보고서) 글 없이 보고서만 고친다 */
export interface WeeklyReportTarget {
  roomId: string | null
  taskId?: string | null
  /** 고칠 주. 없으면 이번 주(업무방에서 열면 그 업무 마감이 든 주) */
  week?: string
  onPosted?: () => void
}

const STEPS = [1, 2, 3, 4, 5] as const
type StepNo = (typeof STEPS)[number]
const LABEL: Record<StepNo, string> = {
  1: "① 이번 주에 어떤 일을 했나요?",
  2: "② 어디까지 했나요?",
  3: "③ 다음 주에는 무엇을 하나요?",
  4: "④ 사진 · 자료",
  5: "⑤ 특이사항 · 건의사항",
}

let seq = 0
const newKey = () => `n${Date.now().toString(36)}${++seq}`

/**
 * 주간보고 시트 — 채팅 ＋ 메뉴와 주간보고 업무의 「주간보고 쓰기」 가 연다. 틀은 회의록 시트와 같다(step-sheet · CRM Step).
 * ① 금주 업무 → ② 업무마다 상태 · 한 일 → ③ 차주 계획 → ④ 사진 · 자료 → ⑤ 특이사항 → ⑥ 미리보기 · 제출.
 * 마친 단계는 한 줄로 접히고 누르면 다시 펼친다. ③ · ④ · ⑤ 는 건너뛸 수 있다. 쓰던 내용은 닫아도 이 기기에 남는다(lib/weekly-draft.ts).
 */
export function WeeklyReportSheet({ open, onOpenChange, target }: { open: boolean; onOpenChange: (open: boolean) => void; target: WeeklyReportTarget }) {
  return (
    <StepSheet open={open} onOpenChange={onOpenChange} title="주간보고" marker="data-weekly-sheet">
      {({ phone }) => <Loader target={target} autoFocus={!phone} onDone={() => onOpenChange(false)} />}
    </StepSheet>
  )
}

/** 그 주의 내 업무 · 이미 쓴 양식을 받는다 — 틀(제목 · 아래 줄)은 바로 뜨고 목록 자리만 뼈대 */
function Loader({ target, autoFocus, onDone }: { target: WeeklyReportTarget; autoFocus: boolean; onDone: () => void }) {
  const [week, setWeek] = useState<string | null>(target.week ?? null)
  const [data, setData] = useState<WeeklyPrefill | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { roomId, taskId } = target

  useEffect(() => {
    let alive = true
    const q = new URLSearchParams()
    if (week) q.set("week", week)
    if (roomId) q.set("roomId", roomId)
    if (taskId) q.set("taskId", taskId)
    fetch(apiUrl(`/api/reports/weekly/form?${q}`), { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!alive) return
        if (res.ok) setData(body as WeeklyPrefill)
        else setError(body.error ?? "주간보고를 불러오지 못했습니다")
      })
      .catch(() => alive && setError("주간보고를 불러오지 못했습니다"))
    return () => {
      alive = false
    }
  }, [week, roomId, taskId])

  if (!data || (week && data.week.isoWeek !== week))
    return (
      <>
        <StepSheetBody>
          {error ? (
            <p role="alert" className="text-[13.5px] text-destructive">{error}</p>
          ) : (
            <div aria-hidden className="flex flex-col gap-2.5">
              <Skeleton className="h-9 w-3/5 rounded-full" />
              <Skeleton className="h-[44px] w-full rounded-xl" />
              <Skeleton className="h-[44px] w-full rounded-xl" />
            </div>
          )}
        </StepSheetBody>
        <StepSheetFooter>
          <Button type="button" variant="ghost" className="h-[44px]" onClick={onDone}>닫기</Button>
        </StepSheetFooter>
      </>
    )
  return <WeeklyForm key={data.week.isoWeek} data={data} target={target} autoFocus={autoFocus} onWeek={setWeek} onDone={onDone} />
}

/** 처음 값 — 이 기기에 쓰던 것 → 이미 낸 것 → 이번 주 내 업무 */
function initialDraft(data: WeeklyPrefill, place: string): WeeklyDraft {
  const saved = data.saved
  const draft = readWeeklyDraft(data.me, data.week.isoWeek, saved?.updatedAt ?? null)
  const attached: WeeklyFile[] = saved?.files.map((f) => ({ id: f.id, name: f.name, photo: f.mimeType.startsWith("image/") })) ?? []
  if (draft) return { ...draft, files: draft.place === place ? draft.files : attached, place }
  if (saved) {
    const { items, next, remarks } = saved.form
    const used = new Set(items.map((t) => t.taskId).filter(Boolean))
    return {
      rows: [
        ...items.map((t) => ({ key: newKey(), taskId: t.taskId, name: t.name, status: t.status, note: t.note, on: true, membersOnly: false })),
        // 낸 뒤에 생긴 업무 · 뺐던 업무 — 꺼진 채로 보인다
        ...data.items.filter((t) => !used.has(t.taskId)).map((t) => ({ key: newKey(), ...t, on: false })),
      ],
      plans: next.map((t) => ({ key: newKey(), ...t })),
      remarks,
      files: attached,
      place,
      done: [...STEPS],
    }
  }
  return {
    // 「참여자만」 업무는 꺼 둔다 — 방 사람들이 모르는 업무 이름이 저절로 올라가지 않게
    rows: data.items.map((t) => ({ key: newKey(), ...t, on: !t.membersOnly })),
    plans: null,
    remarks: "",
    files: [],
    place,
    done: [],
  }
}

function WeeklyForm({ data, target, autoFocus, onWeek, onDone }: { data: WeeklyPrefill; target: WeeklyReportTarget; autoFocus: boolean; onWeek: (isoWeek: string) => void; onDone: () => void }) {
  const place = target.taskId ?? target.roomId ?? ""
  const [init] = useState(() => initialDraft(data, place))
  const [rows, setRows] = useState<WeeklyRow[]>(init.rows)
  const [plans, setPlans] = useState<WeeklyPlanRow[] | null>(init.plans)
  const [remarks, setRemarks] = useState(init.remarks)
  const [files, setFiles] = useState<WeeklyFile[]>(init.files)
  const [initDone] = useState<ReadonlySet<StepNo>>(() => new Set(STEPS.filter((n) => init.done.includes(n))))
  const [done, setDone] = useState(initDone)
  const [adding, setAdding] = useState("")
  const [editing, setEditing] = useState<StepNo | null>(null)
  const [uploading, setUploading] = useState(0)
  const [posting, setPosting] = useState(false)
  const photoRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const submitted = useRef(false)

  // 고친 뒤부터 저장한다 — 열어 보기만 한 시트가 나중에 생긴 업무를 가리지 않게
  const isoWeek = data.week.isoWeek
  useEffect(() => {
    if (submitted.current || (rows === init.rows && plans === init.plans && remarks === init.remarks && files === init.files && done === initDone)) return
    writeWeeklyDraft(data.me, isoWeek, { rows, plans, remarks, files, place, done: [...done] })
  }, [rows, plans, remarks, files, done, place, data.me, isoWeek, init, initDone])

  const on = rows.filter((r) => r.on)
  const input = {
    items: on.map((r) => ({ taskId: r.taskId, name: r.name, status: r.status ?? undefined, note: r.note })),
    next: (plans ?? []).filter((p) => p.name.trim()).map((p) => ({ taskId: p.taskId, name: p.name, schedule: p.schedule, note: p.note })),
    remarks,
  }
  const parsed = WeeklyFormSchema.safeParse(input)
  const current = STEPS.find((n) => !done.has(n)) ?? null
  const showPreview = current === null
  const { filesMax } = data
  // 글이 없는 보고서에는 첨부를 둘 자리가 없다
  const canAttach = !!target.roomId

  const valid: Record<StepNo, boolean> = {
    1: on.length > 0 && on.length <= WEEKLY_ITEMS_MAX && on.every((r) => r.name.trim()),
    2: on.length > 0 && on.every((r) => r.status !== null),
    3: true,
    4: uploading === 0,
    5: true,
  }

  function finish(n: StepNo) {
    // ② 를 마치면 끝나지 않은 업무와 다음 주 마감 업무로 ③ 을 한 번 채운다
    if (n === 2 && plans === null) {
      const open = on.filter((r) => r.status !== "done")
      const due = new Map(data.next.map((t) => [t.taskId, t]))
      const names = new Set(open.map((r) => r.taskId).filter(Boolean))
      setPlans([
        ...open.map((r) => ({ key: newKey(), taskId: r.taskId, name: r.name, schedule: (r.taskId && due.get(r.taskId)?.schedule) || "", note: "" })),
        ...data.next.filter((t) => !names.has(t.taskId)).map((t) => ({ key: newKey(), ...t })),
      ])
    }
    setDone((d) => {
      const next = new Set(d).add(n)
      // ① 에서 새 업무를 더했으면 ② 를 다시 묻는다
      if (n === 1 && on.some((r) => r.status === null)) next.delete(2)
      if (n === 3 && !canAttach) next.add(4)
      return next
    })
    setEditing(null)
  }

  const focusKey = editing ?? current ?? "preview"
  useEffect(() => {
    const t = setTimeout(() => bodyRef.current?.querySelector(`[data-weekly-step="${focusKey}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 60)
    return () => clearTimeout(t)
  }, [focusKey])

  const setRow = (key: string, patch: Partial<WeeklyRow>) => setRows((x) => x.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  const setPlan = (key: string, patch: Partial<WeeklyPlanRow>) => setPlans((x) => (x ?? []).map((p) => (p.key === key ? { ...p, ...patch } : p)))

  function addRow() {
    const name = adding.trim()
    if (!name) return
    setRows((x) => [...x, { key: newKey(), taskId: null, name, status: null, note: "", on: true, membersOnly: false }])
    setAdding("")
  }

  const upload = useCallback(
    async (list: FileList | null, photo: boolean) => {
      const picked = Array.from(list ?? []).slice(0, Math.max(0, filesMax - files.length - uploading))
      if (list && picked.length < list.length) toast.error(`파일은 ${filesMax}개까지 붙일 수 있어요`)
      if (!picked.length) return
      setUploading((n) => n + picked.length)
      for (const f of picked) {
        try {
          let id: string
          // 낼 때까지는 나만 보는 파일로 올린다 — 서버가 글에 붙이면서 그 자리에 맞게 연다(lib/weekly-report-submit.ts)
          if (isLargeUpload(f.size)) id = (await startLargeUpload(f, { scope: "private" })).id
          else {
            const form = new FormData()
            form.append("file", f)
            form.append("scope", "private")
            const res = await fetch(apiUrl("/api/files"), { method: "POST", body: form })
            const body = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(body.error ?? `「${f.name}」 을 올리지 못했습니다`)
            id = body.id
          }
          setFiles((x) => [...x, { id, name: f.name, photo: photo || f.type.startsWith("image/") }])
        } catch (e) {
          toast.error(e instanceof Error ? e.message : `「${f.name}」 을 올리지 못했습니다`)
        } finally {
          setUploading((n) => n - 1)
        }
      }
    },
    [files.length, filesMax, uploading]
  )

  async function post() {
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "주간보고를 확인해 주세요")
      return
    }
    setPosting(true)
    try {
      const res = await fetch(apiUrl("/api/reports/weekly/form"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ week: isoWeek, roomId: target.roomId, taskId: target.taskId ?? null, form: parsed.data, fileIds: canAttach ? files.map((f) => f.id) : [] }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? "주간보고를 내지 못했습니다")
      submitted.current = true
      clearWeeklyDraft(data.me, isoWeek)
      toast.success(body.taskDone ? "주간보고를 냈어요 · 업무 완료" : data.saved?.submittedAt ? "주간보고를 고쳤어요" : "주간보고를 냈어요")
      target.onPosted?.()
      onDone()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "주간보고를 내지 못했습니다")
    } finally {
      setPosting(false)
    }
  }

  const firstOf = (names: string[]) => (names.length ? `${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}건` : ""}` : "건너뜀")
  const summary: Record<StepNo, string> = {
    1: `${weekLabel(data.week)} · ${firstOf(on.map((r) => r.name))}`,
    2: WEEKLY_STATUSES.flatMap((s) => {
      const n = on.filter((r) => r.status === s).length
      return n ? [`${WEEKLY_STATUS_LABEL[s]} ${n}`] : []
    }).join(" · "),
    3: firstOf(input.next.map((p) => p.name)),
    4: files.length ? files.map((f) => f.name).join(", ") : "건너뜀",
    5: remarks.trim().replace(/\s+/g, " ") || "건너뜀",
  }
  const labelOf = (n: StepNo) => (n === 5 && !canAttach ? LABEL[5].replace("⑤", "④") : LABEL[n])
  const expanded = (n: StepNo) => n === current || editing === n
  const step = (n: StepNo, children: ReactNode, skippable = false) => (
    <>
      {done.has(n) && !expanded(n) && <Folded n={n} label={labelOf(n)} text={summary[n]} onOpen={() => setEditing(n)} />}
      <Step show={expanded(n)} autoFocus={autoFocus && (n === 2 || n === 5)} label={labelOf(n)} hint={skippable && !done.has(n) ? <SkipButton onClick={() => { if (n === 3) setPlans([]); finish(n) }} /> : undefined}>
        <div data-weekly-step={n} className="flex min-w-0 flex-col gap-2.5">
          {children}
          <NextButton disabled={!valid[n]} onClick={() => finish(n)} />
        </div>
      </Step>
    </>
  )

  return (
    <>
      <StepSheetBody bodyRef={bodyRef} data-weekly-body>
        {step(1, <>
          <div role="group" aria-label="주" className="flex flex-wrap gap-1.5">
            {data.weeks.map((w, i) => (
              <Pill key={w.isoWeek} small data-weekly-week={w.isoWeek} pressed={w.isoWeek === isoWeek} onClick={() => w.isoWeek !== isoWeek && onWeek(w.isoWeek)}>
                {i === 0 ? "이번 주 " : i === 1 ? "지난주 " : ""}
                {weekLabel(w)}
              </Pill>
            ))}
          </div>
          <div role="group" aria-label="금주 업무" className="flex flex-col gap-1.5">
            {rows.map((r) => (
              <button
                key={r.key}
                type="button"
                data-weekly-row={r.name}
                aria-pressed={r.on}
                onClick={() => setRow(r.key, { on: !r.on })}
                className={`flex min-h-[44px] min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-[14px] transition-colors ${r.on ? "border-primary/40 bg-primary/8" : "text-muted-foreground hover:bg-muted/60"}`}
              >
                <span aria-hidden className={`flex size-[18px] shrink-0 items-center justify-center rounded-full border text-[11px] leading-none ${r.on ? "border-primary bg-primary text-primary-foreground" : ""}`}>{r.on ? "✓" : ""}</span>
                <span className="min-w-0 flex-1 break-keep [overflow-wrap:anywhere]">{r.name}</span>
                {r.membersOnly && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11.5px] text-muted-foreground">참여자만</span>}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Input value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="더할 업무" placeholder="업무 더하기" maxLength={WEEKLY_NAME_MAX} className="h-[44px]"
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); addRow() } }} />
            <Button type="button" variant="outline" size="icon" aria-label="업무 더하기" className="size-[44px]" disabled={!adding.trim()} onClick={addRow}>
              <HugeiconsIcon icon={PlusSignIcon} size={16} />
            </Button>
          </div>
        </>)}

        {step(2, on.map((r, i) => (
          <div key={r.key} data-weekly-item={r.name} className="flex flex-col gap-2 rounded-xl border p-2.5">
            <span className="text-[14px] font-medium break-keep [overflow-wrap:anywhere]">{r.name}</span>
            <div role="group" aria-label={`${r.name} 진행상태`} className="flex flex-wrap gap-1.5">
              {WEEKLY_STATUSES.map((s) => (
                <Pill key={s} small className="min-h-9 pointer-coarse:min-h-[44px]" data-weekly-status={s} pressed={r.status === s} onClick={() => setRow(r.key, { status: s })}>
                  {WEEKLY_STATUS_LABEL[s]}
                </Pill>
              ))}
            </div>
            <Textarea value={r.note} onChange={(e) => setRow(r.key, { note: e.target.value })} aria-label={`업무 ${i + 1} 한 일`} placeholder="한 일 · 결과" rows={2} maxLength={WEEKLY_NOTE_MAX} className="min-h-14 text-[14px]" />
          </div>
        )))}

        {step(3, <>
          {(plans ?? []).map((p, i) => (
            <div key={p.key} data-weekly-plan={i} className="flex flex-col gap-1.5 rounded-xl border p-2.5">
              <div className="flex items-center gap-2">
                <Input value={p.name} onChange={(e) => setPlan(p.key, { name: e.target.value })} aria-label={`차주 업무 ${i + 1}`} placeholder="업무명" maxLength={WEEKLY_NAME_MAX} className="h-[44px]" />
                <Button type="button" variant="ghost" size="icon" className="size-[44px]" aria-label={`차주 업무 ${i + 1} 빼기`} onClick={() => setPlans((x) => (x ?? []).filter((y) => y.key !== p.key))}>
                  <HugeiconsIcon icon={Cancel01Icon} size={14} />
                </Button>
              </div>
              <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2">
                <Input value={p.schedule} onChange={(e) => setPlan(p.key, { schedule: e.target.value })} aria-label={`차주 업무 ${i + 1} 예상 일정`} placeholder="예상 일정" maxLength={60} className="h-[44px]" />
                <Input value={p.note} onChange={(e) => setPlan(p.key, { note: e.target.value })} aria-label={`차주 업무 ${i + 1} 비고`} placeholder="비고" maxLength={300} className="h-[44px]" />
              </div>
            </div>
          ))}
          <Button type="button" variant="outline" className="h-[44px] self-start" disabled={(plans?.length ?? 0) >= WEEKLY_ITEMS_MAX} onClick={() => setPlans((x) => [...(x ?? []), { key: newKey(), taskId: null, name: "", schedule: "", note: "" }])}>
            <HugeiconsIcon icon={PlusSignIcon} size={14} /> 차주 업무 더하기
          </Button>
        </>, true)}

        {canAttach && step(4, <>
          <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" data-weekly-photo-input onChange={(e) => { void upload(e.target.files, true); e.target.value = "" }} />
          <input ref={fileRef} type="file" multiple className="hidden" data-weekly-file-input onChange={(e) => { void upload(e.target.files, false); e.target.value = "" }} />
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="h-[44px]" disabled={files.length + uploading >= filesMax} onClick={() => photoRef.current?.click()}>
              <HugeiconsIcon icon={Image01Icon} size={16} /> 사진
            </Button>
            <Button type="button" variant="outline" className="h-[44px]" disabled={files.length + uploading >= filesMax} onClick={() => fileRef.current?.click()}>
              <HugeiconsIcon icon={Attachment01Icon} size={16} /> 파일
            </Button>
            {uploading > 0 && <Spinner className="self-center" />}
          </div>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {files.map((f) => (
                <Chip key={f.id} data-weekly-file={f.name} onRemove={() => setFiles((x) => x.filter((y) => y.id !== f.id))} removeLabel={`${f.name} 빼기`}>
                  <HugeiconsIcon icon={f.photo ? Image01Icon : Attachment01Icon} size={12} className="shrink-0" />
                  <span className="max-w-40 truncate">{f.name}</span>
                </Chip>
              ))}
            </div>
          )}
        </>, true)}

        {step(5, <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} aria-label="특이사항 · 건의사항" rows={3} maxLength={WEEKLY_REMARKS_MAX} className="text-[14px]" />, true)}

        <Step show={showPreview} label={`${canAttach ? "⑥" : "⑤"} 이대로 낼까요?`}>
          <div data-weekly-step="preview" data-weekly-preview className="max-h-72 overflow-y-auto rounded-xl border bg-muted/30 px-3 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {parsed.success ? formatWeeklyReport(parsed.data, data.week) : parsed.error.issues[0]?.message}
          </div>
        </Step>
      </StepSheetBody>

      <StepSheetFooter>
        <Button type="button" variant="ghost" className="h-[44px]" onClick={onDone}>닫기</Button>
        {showPreview && (
          <Button type="button" data-weekly-post className="h-[44px] px-6" disabled={!parsed.success || !valid[2] || posting || uploading > 0} onClick={post}>
            {posting && <Spinner />}
            {data.saved?.submittedAt ? "다시 내기" : "제출"}
          </Button>
        )}
      </StepSheetFooter>
    </>
  )
}
