"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { PlusSignIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { apiUrl } from "@/lib/base-path"

interface ParentOption {
  id: string
  name: string
  /** 범위 안 상위 이름(A › B) */
  path: string | null
}

/**
 * 인턴의 「새 업무」 — 직원 폼(프로젝트 · 제품 · 채팅 글 연결)은 인턴에게 닫힌 목록을 부른다.
 * 인턴은 맡은 업무의 하위로만 만든다: 상위를 반드시 고르고, 서버(POST /api/tasks)가 범위 안인지 다시 본다.
 */
export function InternTaskCreateButton({ parents, currentUserId }: { parents: ParentOption[]; currentUserId: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [parentId, setParentId] = useState("")
  const [saving, setSaving] = useState(false)
  const none = parents.length === 0

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const n = name.trim()
    if (!n || !parentId || saving) return
    setSaving(true)
    try {
      const res = await fetch(apiUrl("/api/tasks"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: n, parentTaskId: parentId, ownerIds: [currentUserId] }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(body?.error ?? "만들지 못했습니다")
      }
      setOpen(false)
      setName("")
      setParentId("")
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "만들지 못했습니다")
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Button
        size="sm"
        className="touch-hit shrink-0 gap-1.5 max-sm:size-8 max-sm:px-0"
        onClick={() => setOpen(true)}
        disabled={none}
        title={none ? "맡은 업무가 있어야 그 하위로 만들 수 있습니다" : undefined}
      >
        <HugeiconsIcon icon={PlusSignIcon} size={14} aria-hidden />
        <span className="sr-only sm:not-sr-only">새 업무</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={submit} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>새 업무</DialogTitle>
              <DialogDescription>맡은 업무의 하위 업무로 만듭니다.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="intern-task-parent">상위 업무</Label>
              <NativeSelect id="intern-task-parent" value={parentId} onChange={(e) => setParentId(e.target.value)} required>
                <NativeSelectOption value="" disabled>
                  상위 업무를 고르세요
                </NativeSelectOption>
                {parents.map((p) => (
                  <NativeSelectOption key={p.id} value={p.id}>
                    {p.path ? `${p.path} › ${p.name}` : p.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="intern-task-name">업무 이름</Label>
              <Input id="intern-task-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} required />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                취소
              </Button>
              <Button type="submit" disabled={!name.trim() || !parentId || saving}>
                {saving ? "만드는 중…" : "만들기"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
