import { Skeleton } from "@/components/ui/skeleton"
import { ChatMailSwitch, ChatMailTitle } from "@/components/messenger/chat-mail-switch"

/** 틀(목록 칸 · 전환)은 바로, 스레드 줄만 스켈레톤 */
export default function Loading() {
  return (
    <div data-messenger className="flex h-full min-h-0 flex-col md:pt-12">
      <div className="flex min-h-0 flex-1">
        <aside className="flex min-h-0 w-full flex-col border-r md:w-[340px] md:shrink-0 lg:w-[360px]">
          <div className="flex shrink-0 items-center pt-[var(--safe-top)] pl-4 md:px-4 md:pt-3 md:pb-2">
            <ChatMailTitle active="mail" className="md:hidden" />
            <ChatMailSwitch active="mail" className="max-md:hidden" />
          </div>
          <div className="flex flex-col">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="flex flex-col gap-1.5 px-4 py-3" style={{ opacity: 1 - i * 0.12 }}>
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-[80%]" />
              </div>
            ))}
          </div>
        </aside>
        <section className="hidden flex-1 md:flex" />
      </div>
    </div>
  )
}
