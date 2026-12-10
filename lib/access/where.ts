// 글 · 파일을 볼 수 있는 조건 — 직원은 기존 규칙(lib/chat-rooms.ts visibleMessageWhere · lib/file-access.ts visibleFileWhere) 그대로,
// 인턴은 범위(lib/access/principal.ts). 막힌 계정은 아무것도 고르지 않는다.
// 사람 한 명의 글 · 파일을 모으는 곳은 동기 조건 대신 이것을 쓴다.
import type { Prisma } from "@/generated/prisma/client"
import { visibleMessageWhere } from "@/lib/chat-rooms"
import { visibleFileWhere } from "@/lib/file-access"
import { internFileWhere, internMessageWhere, principalFor } from "./principal"

const NONE = { id: { in: [] as string[] } }

export async function messageWhereFor(userId: string): Promise<Prisma.ChatMessageWhereInput> {
  const p = await principalFor(userId)
  if (p.kind === "intern") return internMessageWhere(userId, p.scope)
  if (p.kind === "none") return NONE
  return visibleMessageWhere(userId)
}

export async function fileWhereFor(userId: string): Promise<Prisma.FileWhereInput> {
  const p = await principalFor(userId)
  if (p.kind === "intern") return internFileWhere(userId, p.scope)
  if (p.kind === "none") return NONE
  return visibleFileWhere(userId)
}

/**
 * 인턴에게 보낼 글 목록의 답장 인용을 다듬는다 — 인용한 원글이 범위 밖(전사방 바닥 · 다른 업무)이면 replyTo 를 null 로.
 * 직원은 그대로 돌려준다. 글 자체는 이미 범위로 걸러 온 것이라 여기서는 인용만 본다.
 */
export async function scrubReplies<T extends { replyTo: { id: string } | null }>(rows: T[], userId: string): Promise<T[]> {
  const p = await principalFor(userId)
  if (p.kind !== "intern") return rows
  const ids = [...new Set(rows.map((m) => m.replyTo?.id).filter((x): x is string => !!x))]
  if (ids.length === 0) return rows
  const { prisma } = await import("@/lib/db")
  const ok = new Set(
    (await prisma.chatMessage.findMany({ where: { AND: [{ id: { in: ids } }, internMessageWhere(userId, p.scope)] }, select: { id: true } })).map((r) => r.id)
  )
  return rows.map((m) => (m.replyTo && !ok.has(m.replyTo.id) ? { ...m, replyTo: null } : m))
}
