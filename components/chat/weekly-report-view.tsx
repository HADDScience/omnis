import { WEEKLY_STATUS_LABEL, type WeeklyStatus } from "@/lib/schemas/weekly-report"
import type { WeeklyCard } from "@/lib/weekly-report-format"

const TONE: Record<WeeklyStatus, string> = {
  done: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  doing: "bg-primary/10 text-primary",
  hold: "bg-muted text-muted-foreground",
}

export function WeeklyStatusBadge({ status }: { status: WeeklyStatus }) {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${TONE[status]}`}>{WEEKLY_STATUS_LABEL[status]}</span>
}

/** 주간보고 전문 — 채팅 카드를 펼쳤을 때와 보고서 화면이 같이 쓴다 */
export function WeeklyReportView({ report }: { report: Pick<WeeklyCard, "items" | "next" | "remarks"> }) {
  return (
    <div data-weekly-full className="flex min-w-0 flex-col gap-3">
      <Section title="금주 업무">
        <ol className="flex flex-col gap-2">
          {report.items.map((t, i) => (
            <li key={i} className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 font-medium break-keep [overflow-wrap:anywhere]">{t.name}</span>
                <WeeklyStatusBadge status={t.status} />
              </span>
              {t.note && <span className="text-muted-foreground whitespace-pre-wrap break-keep [overflow-wrap:anywhere]">{t.note}</span>}
            </li>
          ))}
        </ol>
      </Section>
      {report.next.length > 0 && (
        <Section title="차주 계획">
          <ol className="flex flex-col gap-2">
            {report.next.map((t, i) => (
              <li key={i} className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium break-keep [overflow-wrap:anywhere]">{t.name}</span>
                {(t.schedule || t.note) && <span className="text-muted-foreground break-keep [overflow-wrap:anywhere]">{[t.schedule, t.note].filter(Boolean).join(" · ")}</span>}
              </li>
            ))}
          </ol>
        </Section>
      )}
      {report.remarks && (
        <Section title="특이사항 · 건의사항">
          <span className="whitespace-pre-wrap break-keep [overflow-wrap:anywhere]">{report.remarks}</span>
        </Section>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5 border-t pt-2.5">
      <h4 className="text-[12px] font-normal text-muted-foreground">{title}</h4>
      {children}
    </section>
  )
}
