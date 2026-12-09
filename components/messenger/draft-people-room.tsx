"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { MessageInput } from "@/components/chat/message-input"
import { Spinner } from "@/components/ui/spinner"
import { apiUrl } from "@/lib/base-path"
import { isLargeUpload } from "@/lib/large-upload/rules"
import { startLargeUpload } from "@/lib/large-upload/client"
import type { PeopleDraft } from "@/lib/chat-people"
import { RoomHeader } from "./room-header"
import { useRoomListReload } from "./messenger-shell"

/** 이 임시 방이 가리키는 상대 — 첫 글을 보낼 때 그대로 서버에 다시 준다 */
export type DraftTarget = { self: true } | { userIds: string[]; name?: string }

/**
 * 아직 만들지 않은 방(카카오톡 · 슬랙처럼) — 머리와 입력창만 있고 DB 에는 아무것도 없다.
 * 첫 글을 보내면 POST /api/chat/people-rooms 가 방 · 참여자 · 글을 한 번에 만들고 그 방으로 옮긴다.
 * 글 없이 다른 방으로 가거나 화면을 나가면 이 상태는 그냥 사라진다 — 방 목록 · 알림 · 폴링에 걸릴 것이 없다.
 */
export function DraftPeopleRoom({ draft, target }: { draft: PeopleDraft; target: DraftTarget }) {
  const router = useRouter()
  const reloadList = useRoomListReload()
  const [sending, setSending] = useState<string | null>(null)
  const group = draft.kind === "GROUP"
  const others = draft.members.filter((m, i) => (draft.self ? true : i > 0))

  async function upload(file: File) {
    if (isLargeUpload(file.size)) return (await startLargeUpload(file, { scope: "private" })).id
    const form = new FormData()
    form.append("file", file)
    // 참여자만 보는 파일 — 붙기 전에는 나만, 첫 글에 붙으면 이 방 참여자만(lib/file-access.ts)
    form.append("scope", "private")
    const res = await fetch(apiUrl("/api/files"), { method: "POST", body: form })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? `「${file.name}」 을 올리지 못했습니다`)
    return data.id as string
  }

  async function send(content: string, files?: File[], nasPaths?: string[]) {
    setSending(content.trim() || (files?.[0]?.name ?? nasPaths?.[0] ?? ""))
    try {
      const fileIds: string[] = []
      for (const f of files ?? []) fileIds.push(await upload(f))
      for (const path of nasPaths ?? []) {
        const res = await fetch(apiUrl("/api/files/nas"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, scope: "private" }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? "시놀로지 파일을 연결하지 못했습니다")
        fileIds.push(data.id)
      }
      const res = await fetch(apiUrl("/api/chat/people-rooms"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...target, message: { content, ...(fileIds.length ? { fileIds } : {}), clientId: crypto.randomUUID() } }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.roomId) throw new Error(data.error ?? "보내지 못했어요")
      reloadList()
      router.replace(`/chat/${data.roomId}`)
    } catch (e) {
      setSending(null)
      // 던지면 입력창이 쓴 글 · 첨부를 되돌린다(MessageInput 의 약속)
      throw e instanceof Error ? e : new Error("보내지 못했어요")
    }
  }

  return (
    <div data-chat-room-chrome data-people-draft={draft.kind} className="relative flex min-h-0 flex-1 flex-col">
      <RoomHeader
        capsule
        title={draft.title}
        subtitle={draft.self ? "나만 보는 방이에요 · 메모와 파일을 남겨 두세요" : group ? `단톡방 · ${draft.members.length}명 · 참여자만 보여요` : "1:1 대화 · 두 사람만 보여요"}
      />
      <div className="flex min-h-0 flex-1 flex-col justify-end overflow-y-auto px-4 pt-[72px] pb-4 md:pt-4">
        {sending !== null && (
          <div className="flex justify-end">
            <span data-people-draft-sending className="inline-flex max-w-[80%] items-center gap-2 rounded-2xl bg-primary/10 px-3.5 py-2 text-[14px] break-keep [overflow-wrap:anywhere] opacity-70 in-data-[messenger]:text-[16px]">
              <Spinner className="size-3.5 shrink-0" />
              {sending}
            </span>
          </div>
        )}
      </div>
      <div
        data-room-composer-chrome
        className="shrink-0 border-t max-md:in-data-[messenger]:room-edge-bottom max-md:in-data-[messenger]:border-t-0 max-md:in-data-[messenger]:pb-[var(--nav-offset-bottom)] max-md:in-data-[messenger]:[&_[data-composer]]:bg-transparent"
      >
        <MessageInput
          onSend={send}
          disabled={sending !== null}
          users={others}
          commands={false}
          taskMentions={false}
          placeholder="메시지 입력...  @ 사람"
        />
      </div>
    </div>
  )
}
