// 회의록 상세(/omnis/meetings/[noteId]) — 칸 값 · 안건 · 원래 채팅 글 · 첨부 · PDF 내려받기. 서버에서 그린다.
import { Skeleton } from "@/components/ui/skeleton"
import { apiUrl } from "@/lib/base-path"
import { humanSize } from "@/lib/hr/interview-pack"
import type { MeetingDetail } from "@/lib/meeting-notes-view"

function Field({ label, value, testId }: { label: string; value: string | null; testId?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-[14px]" data-meeting-field={testId}>
        {value || "—"}
      </dd>
    </div>
  )
}

export function MeetingDetailBody({ note }: { note: MeetingDetail }) {
  return (
    <article data-meeting-detail={note.id}>
      <header className="glass mb-4 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-muted-foreground">{note.kindLabel}</div>
            <h1 className="mt-1 break-words text-[20px] font-bold tracking-[-0.02em]">{note.title}</h1>
            <div className="mt-1 text-[13px] text-muted-foreground">{note.when}</div>
          </div>
          <a
            href={apiUrl(`/api/meeting-notes/${note.id}/pdf`)}
            download
            data-meeting-pdf
            className="glass-pill touch-target shrink-0 rounded-full px-4 py-2 text-[13px] font-semibold"
          >
            PDF 내려받기
          </a>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <Field label="장소" value={note.place} />
          <Field label="상대 기관" value={note.orgText} />
          <Field label="쓴 사람" value={note.author} />
          <Field label="참석자" value={note.attendees.join(", ")} />
          <Field label="기사화 여부" value={note.pressLabel} testId="press" />
          <Field label="업무" value={note.taskTitle} />
        </dl>
      </header>

      {note.agenda.length > 0 && (
        <section className="mb-4 rounded-2xl border bg-card p-4 sm:p-5">
          <h2 className="mb-2 text-[14px] font-semibold">안건</h2>
          <ol className="space-y-2 text-[14px]">
            {note.agenda.map((a, i) => (
              <li key={i}>
                <div className="font-medium">
                  {i + 1}. {a.title}
                  {a.owner && <span className="ml-1 text-[12px] font-normal text-muted-foreground">{a.owner}</span>}
                </div>
                {a.notes.length > 0 && (
                  <ul className="mt-1 space-y-0.5 pl-4 text-[13px] text-muted-foreground">
                    {a.notes.map((n, j) => (
                      <li key={j}>- {n}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {note.takeaways && (
        <section className="mb-4 rounded-2xl border bg-card p-4 sm:p-5">
          <h2 className="mb-2 text-[14px] font-semibold">참고할 점</h2>
          <p className="whitespace-pre-wrap text-[14px]">{note.takeaways}</p>
        </section>
      )}

      <section className="mb-4 rounded-2xl border bg-card p-4 sm:p-5">
        <h2 className="mb-2 text-[14px] font-semibold">원래 채팅 글</h2>
        <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed" data-meeting-message>
          {note.message.content}
        </p>
      </section>

      {note.message.files.length > 0 && (
        <section className="rounded-2xl border bg-card p-4 sm:p-5">
          <h2 className="mb-2 text-[14px] font-semibold">첨부 {note.message.files.length}</h2>
          <ul className="space-y-1 text-[13px]">
            {note.message.files.map((f) => (
              <li key={f.id} className="flex items-center gap-2">
                <a href={apiUrl(`/api/files/${f.id}/raw`)} target="_blank" rel="noreferrer" className="min-w-0 truncate underline-offset-2 hover:underline" data-meeting-file>
                  {f.name}
                </a>
                <span className="shrink-0 text-[12px] text-muted-foreground">{humanSize(f.size)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  )
}

export function MeetingDetailSkeleton() {
  return (
    <div aria-busy="true">
      <div className="glass mb-4 rounded-2xl p-4 sm:p-5">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="mt-2 h-6 w-2/3" />
        <Skeleton className="mt-2 h-3 w-40" />
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i}>
              <Skeleton className="h-3 w-12" />
              <Skeleton className="mt-1.5 h-4 w-24" />
            </div>
          ))}
        </div>
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="mb-4 rounded-2xl border bg-card p-4 sm:p-5">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="mt-3 h-3 w-full" />
          <Skeleton className="mt-2 h-3 w-5/6" />
        </div>
      ))}
    </div>
  )
}
