import { cn } from "@/lib/utils"

/**
 * 대화를 받는 동안의 표시 — 머리줄 바로 아래 2px 띠가 흐른다. 글을 가리지 않는다(2026-12-02, 예전 「새 글을 받는 중…」 알약은 글을 덮었다).
 * 폰 메신저의 유리 머리(56px)는 글 칸 위에 떠 있어 그 아래에 둔다. 읽기 프로그램에는 문장으로 알린다
 */
export function RoomLoadingBar({ label, className, ...rest }: { label: string; className?: string } & React.ComponentProps<"div">) {
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 z-[4] h-[2px] overflow-hidden max-md:in-data-[messenger]:top-[56px]",
        className,
      )}
      {...rest}
    >
      <div aria-hidden className="room-loading-bar h-full w-1/3 rounded-full bg-primary/70" />
    </div>
  )
}
