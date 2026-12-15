// 메일 첨부 — 화면이 먼저 올린 파일(id)을 확인하고 실물을 읽어 보낼 첨부로 만든다. 규칙은 lib/mail/attach.ts
import type { Readable } from "node:stream"
import { prisma } from "@/lib/db"
import { openFileObject } from "@/lib/file-object"
import { checkMailFiles } from "./attach"
import type { OutgoingFile } from "./service"

async function readAll(body: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of body as AsyncIterable<Buffer | Uint8Array | string>) {
    const b = Buffer.from(c)
    n += b.length
    if (n > limit) throw new Error("파일 크기가 올린 기록과 다릅니다")
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}

export type LoadMailFiles = { ok: true; files: OutgoingFile[] } | { ok: false; status: number; error: string }

/** 고른 순서대로 읽는다. 크기가 기록과 다르면 보내지 않는다 */
export async function loadMailFiles(userId: string, ids: string[]): Promise<LoadMailFiles> {
  if (!ids.length) return { ok: true, files: [] }
  const rows = await prisma.file.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, path: true, size: true, mimeType: true, privateToUserId: true, messageId: true, taskId: true },
  })
  const check = checkMailFiles(ids, rows, userId)
  if (!check.ok) return check
  return readMailFileRows(check.rows.map((row) => rows.find((r) => r.id === row.id)!))
}

type StoredRow = { id: string; name: string; path: string; size: number; mimeType: string; privateToUserId: string | null; messageId: string | null; taskId: string | null }

/** 확인을 마친 파일 행 → 보낼 첨부. 크기가 기록과 다르면 보내지 않는다(옴니스 초안 카드도 쓴다 — lib/mail/draft.ts) */
export async function readMailFileRows(rows: StoredRow[]): Promise<LoadMailFiles> {
  const files: OutgoingFile[] = []
  for (const full of rows) {
    const row = full
    try {
      const obj = await openFileObject(full)
      if (obj.status < 200 || obj.status >= 300) throw new Error(`저장소 응답 ${obj.status}`)
      const content = await readAll(obj.body, row.size)
      if (content.length !== row.size) throw new Error("파일 크기가 올린 기록과 다릅니다")
      files.push({ filename: row.name, contentType: row.mimeType || "application/octet-stream", content })
    } catch (e) {
      console.error("[mail] 첨부 읽기 실패", row.id, e instanceof Error ? e.message : e)
      return { ok: false, status: 502, error: `「${row.name}」 을 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요` }
    }
  }
  return { ok: true, files }
}
