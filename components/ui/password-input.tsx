"use client"

import { forwardRef, useLayoutEffect, useRef, useState, type ComponentProps } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { LockPasswordIcon, ViewIcon, ViewOffIcon } from "@hugeicons/core-free-icons"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

type Props = Omit<ComponentProps<typeof Input>, "type"> & {
  /** 토글의 이름 — 「{label} 보기 / 숨기기」. 칸의 라벨과 같게 준다 */
  label?: string
  /** 칸 왼쪽 자물쇠 아이콘 */
  lockIcon?: boolean
  /** 칸을 감싸는 상자의 class */
  wrapperClassName?: string
}

/**
 * 비밀번호 칸 + 눈 아이콘 토글. 누르면 글자가 보이고 다시 누르면 숨는다(칸마다 따로).
 * - 토글은 44px 터치 영역, aria-label · aria-pressed · aria-controls
 * - 누를 때 칸의 초점과 커서 위치를 지킨다 — 폰 키보드가 닫히지 않는다
 * - 보일 때도 자동 고침 · 자동 대문자 · 맞춤법 검사를 끈다(글자가 바뀌지 않게)
 * - autoComplete 는 부르는 쪽이 준 그대로(current-password · new-password)
 */
export const PasswordInput = forwardRef<HTMLInputElement, Props>(function PasswordInput(
  { label = "비밀번호", lockIcon = false, wrapperClassName, className, id, ...rest },
  ref,
) {
  const [visible, setVisible] = useState(false)
  const inner = useRef<HTMLInputElement | null>(null)
  const caret = useRef<[number, number] | null>(null)

  function toggle() {
    const el = inner.current
    // 초점은 누르는 순간(mousedown 막음) 칸에 남아 있다. 커서 위치만 기억해 둔다
    caret.current = el && document.activeElement === el && el.selectionStart !== null && el.selectionEnd !== null ? [el.selectionStart, el.selectionEnd] : null
    setVisible((v) => !v)
  }

  // type 이 바뀌면 일부 브라우저가 커서를 맨 앞으로 옮긴다 — 그리기 직후 되돌린다(아직 그 칸에 있을 때만)
  useLayoutEffect(() => {
    const el = inner.current
    const c = caret.current
    caret.current = null
    if (el && c && document.activeElement === el) el.setSelectionRange(c[0], c[1])
  }, [visible])

  return (
    <div className={cn("relative", wrapperClassName)}>
      {lockIcon && (
        <HugeiconsIcon
          icon={LockPasswordIcon}
          size={17}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
        />
      )}
      <Input
        {...rest}
        id={id}
        ref={(el) => {
          inner.current = el
          if (typeof ref === "function") ref(el)
          else if (ref) ref.current = el
        }}
        type={visible ? "text" : "password"}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className={cn(lockIcon && "pl-10", "pr-[48px]", className)}
      />
      <button
        type="button"
        data-password-toggle
        aria-label={`${label} ${visible ? "숨기기" : "보기"}`}
        aria-pressed={visible}
        aria-controls={id}
        // 누르는 순간 칸에서 초점이 빠지지 않게(폰 키보드 유지)
        onPointerDown={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        className="group absolute top-1/2 right-0.5 flex size-[44px] -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
      >
        <span
          className={cn(
            "flex size-[32px] items-center justify-center rounded-full transition-all duration-150 group-focus-visible:ring-3 group-focus-visible:ring-ring/50 group-active:scale-[0.92]",
            visible ? "glass text-foreground" : "group-hover:bg-foreground/5",
          )}
        >
          <HugeiconsIcon icon={visible ? ViewOffIcon : ViewIcon} size={18} aria-hidden />
        </span>
      </button>
    </div>
  )
})
