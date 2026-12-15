"use client"

// 메일 첨부 — 고르는 즉시 옴니스 첨부 경로로 올린다(4MB 이하 /api/files, 넘으면 큰 첨부 경로 · 둘 다 scope=private).
// 보내기에는 올린 파일의 id 만 실린다 — 규칙과 까닭은 lib/mail/attach.ts. 옴니스 방 첨부(components/messenger/omnis-attach.tsx)와 같은 길이다.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { apiUrl } from "@/lib/base-path"
import { cancelLargeUpload, largeUploadId, largeUploadServerSnapshot, largeUploadSnapshot, startLargeUpload, subscribeLargeUploads } from "@/lib/large-upload/client"
import { attachLimitBytes, isLargeUpload } from "@/lib/large-upload/rules"
import { MAIL_ATTACH_LIMIT_ERROR, MAIL_ATTACH_MAX_FILES, mbLabel, pickWithinLimit } from "@/lib/mail/attach"
import { reportIncident } from "@/lib/report-client-error"

export interface MailAttachItem {
  key: string
  name: string
  size: number
  status: "uploading" | "done" | "error"
  /** 작은 파일의 올린 비율(0~100). 큰 파일은 큰 첨부 관리자의 진행을 따로 읽는다 */
  percent: number
  error?: string
  fileId?: string
  /** 다시 시도 · 큰 파일 진행 찾기에 쓴다. 이미 올린 채 넘겨받은 첨부(초안 되살리기 · 메일 초안 카드)는 없다 */
  file?: File
  large: boolean
}

let seq = 0

/** 작은 파일 — 진행을 보려고 XHR 로 올린다 */
function uploadSmall(file: File, onProgress: (percent: number) => void, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("POST", apiUrl("/api/files"))
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.min(99, Math.floor((e.loaded / e.total) * 100)))
    xhr.onload = () => {
      let data: { id?: string; error?: string } | null = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data?.id) resolve(data.id)
      else reject(new Error(data?.error ?? `올리지 못했습니다 (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error(navigator.onLine ? "올리지 못했습니다 — 연결이 끊겼습니다" : "오프라인이라 올리지 못했습니다"))
    xhr.onabort = () => reject(new DOMException("aborted", "AbortError"))
    signal.addEventListener("abort", () => xhr.abort(), { once: true })
    const form = new FormData()
    form.append("file", file)
    form.append("scope", "private")
    xhr.send(form)
  })
}

export function useMailAttachments(initial: { fileId: string; name: string; size: number }[] = []) {
  const [items, setItems] = useState<MailAttachItem[]>(() =>
    initial.map((f) => ({ key: `mail-att-${++seq}`, name: f.name, size: f.size, status: "done", percent: 100, fileId: f.fileId, large: false })),
  )
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const aborts = useRef(new Map<string, AbortController>())
  // 화면을 떠나면 올리던 작은 파일을 멈춘다(큰 파일은 관리자가 이어 올릴 수 있게 둔다)
  useEffect(() => {
    const map = aborts.current
    return () => map.forEach((a) => a.abort())
  }, [])

  const patch = useCallback((key: string, next: Partial<MailAttachItem>) => setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...next } : i))), [])

  const run = useCallback(
    (item: MailAttachItem) => {
      const file = item.file
      if (!file) return
      patch(item.key, { status: "uploading", percent: 0, error: undefined })
      if (item.large) {
        // 실패 알림은 startLargeUpload 가 이미 남긴다
        startLargeUpload(file, { scope: "private" })
          .then((f) => patch(item.key, { status: "done", percent: 100, fileId: f.id }))
          .catch((e: Error) => {
            if (!itemsRef.current.some((i) => i.key === item.key)) return
            patch(item.key, { status: "error", error: e.message })
          })
        return
      }
      const ctl = new AbortController()
      aborts.current.set(item.key, ctl)
      uploadSmall(file, (percent) => patch(item.key, { percent }), ctl.signal)
        .then((id) => patch(item.key, { status: "done", percent: 100, fileId: id }))
        .catch((e: Error) => {
          if (e.name === "AbortError") return
          patch(item.key, { status: "error", error: e.message })
          reportIncident({ kind: "upload_failed", message: e.message, size: item.size, fileName: item.name })
        })
        .finally(() => aborts.current.delete(item.key))
    },
    [patch],
  )

  const add = useCallback(
    (picked: File[]) => {
      const perFile = attachLimitBytes()
      const tooBig = picked.filter((f) => f.size > perFile)
      if (tooBig.length) toast.error(`${Math.floor(perFile / 1024 / 1024)}MB 가 넘는 파일은 올릴 수 없습니다`, { description: tooBig.map((f) => `「${f.name}」 ${mbLabel(f.size)}`).join(" · ") })
      const cur = itemsRef.current
      const { accepted, rejected, reason } = pickWithinLimit(
        { total: cur.reduce((n, i) => n + i.size, 0), count: cur.length },
        picked.filter((f) => f.size <= perFile),
      )
      if (rejected.length)
        toast.error(reason === "count" ? `파일은 한 통에 ${MAIL_ATTACH_MAX_FILES}개까지 붙일 수 있습니다` : MAIL_ATTACH_LIMIT_ERROR, {
          description: rejected.map((f) => `「${f.name}」 ${mbLabel(f.size)}`).join(" · "),
        })
      const fresh: MailAttachItem[] = accepted.map((file) => ({ key: `mail-att-${++seq}`, name: file.name, size: file.size, status: "uploading", percent: 0, file, large: isLargeUpload(file.size) }))
      if (!fresh.length) return
      setItems((prev) => [...prev, ...fresh])
      fresh.forEach(run)
    },
    [run],
  )

  const retry = useCallback((key: string) => {
    const item = itemsRef.current.find((i) => i.key === key)
    if (item && item.status === "error") run(item)
  }, [run])

  const remove = useCallback((key: string) => {
    const item = itemsRef.current.find((i) => i.key === key)
    if (!item) return
    aborts.current.get(key)?.abort()
    if (item.large && item.status === "uploading" && item.file) cancelLargeUpload(largeUploadId(item.file, { scope: "private" }))
    setItems((prev) => prev.filter((i) => i.key !== key))
  }, [])

  return {
    items,
    add,
    retry,
    remove,
    fileIds: items.filter((i) => i.status === "done" && i.fileId).map((i) => i.fileId!),
    uploading: items.some((i) => i.status === "uploading"),
    failed: items.some((i) => i.status === "error"),
  }
}

export type MailAttachments = ReturnType<typeof useMailAttachments>

/** 큰 파일의 지금 진행률 — 큰 첨부 관리자(화면이 바뀌어도 살아 있는 모듈)를 읽는다 */
export function useLargePercent(item: MailAttachItem): number | null {
  const views = useSyncExternalStore(subscribeLargeUploads, largeUploadSnapshot, largeUploadServerSnapshot)
  if (!item.large || item.status !== "uploading" || !item.file) return null
  const id = largeUploadId(item.file, { scope: "private" })
  return views.find((v) => v.id === id)?.percent ?? 0
}
