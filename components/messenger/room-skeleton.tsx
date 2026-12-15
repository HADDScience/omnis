import { Skeleton } from "@/components/ui/skeleton"

/** 방을 여는 동안 — 머리 한 줄 + 오가는 말 몇 줄 + 입력창. 실제 대화 칸과 높이를 맞춘다 */
export function RoomSkeleton() {
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy aria-label="대화를 불러오는 중">
      <div className="flex min-h-[64px] shrink-0 items-center gap-2 border-b px-4 py-1.5">
        <Skeleton className="h-5 w-44" />
      </div>
      <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-6 px-4 py-4 sm:px-6">
        <Skeleton className="ml-auto h-12 w-1/2 rounded-3xl" />
        <div className="flex gap-3">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-2.5">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        </div>
        <Skeleton className="ml-auto h-12 w-1/3 rounded-3xl" />
      </div>
      <div className="shrink-0 border-t px-3 pb-3 pt-2 sm:px-6">
        <Skeleton className="mx-auto h-[58px] w-full max-w-[760px] rounded-[29px]" />
      </div>
    </div>
  )
}

/**
 * 글 칸만 불러오는 중 — 머리 · 입력창은 이미 그려져 있고 글 자리에만 말풍선 모양을 둔다.
 * 글이 쌓이는 아래쪽부터 놓아, 글이 오면 같은 자리를 이어받는다(방 입장 덮개 · ChatPanel 첫 불러오기).
 * 폰 전사 · 사람 · 옴니스 방(data-chat-room-chrome)은 머리 · 입력창이 글 위에 뜨므로 그만큼 비운다
 */
export function MessageSkeleton() {
  return (
    <div
      data-message-skeleton
      className="mx-auto flex w-full max-w-[760px] flex-1 flex-col justify-end gap-6 px-4 py-4 sm:px-6 max-md:in-data-[messenger]:in-data-[chat-room-chrome]:pt-[calc(56px+8px)] max-md:in-data-[messenger]:in-data-[chat-room-chrome]:pb-[calc(var(--room-bottom-h,72px)+8px)]"
      aria-hidden
    >
      <div className="flex gap-3">
        <Skeleton className="size-9 shrink-0 rounded-full" />
        <div className="flex flex-1 flex-col gap-2.5">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-20 w-2/3 rounded-3xl" />
        </div>
      </div>
      <Skeleton className="ml-auto h-12 w-1/2 rounded-3xl" />
      <div className="flex gap-3">
        <Skeleton className="size-9 shrink-0 rounded-full" />
        <Skeleton className="h-12 w-2/5 rounded-3xl" />
      </div>
      <Skeleton className="ml-auto h-12 w-1/3 rounded-3xl" />
    </div>
  )
}
