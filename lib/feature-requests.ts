// 기능 요청 — 옴니스(앱 AI)가 「지금 기능이 없어 못 한다」 고 본 것을 사용자가 확인하면 개발자에게 전달한다.
//
// 저장: FeatureRequest(묶음) + FeatureRequestEntry(요청 한 번). 같은 요청은 열린(완료 아닌) 묶음 하나에 붙인다.
// 알림: lib/notify-recipients.ts — 관리자 화면에서 지정한 사람, 비어 있으면 ALERT_EMAIL_TO 와 같은 이메일의 재직 계정.
//   ① 옴니스 알림(벨 · 푸시) ② 운영 알림 메일(lib/alert-mail — Resend). 둘 다 실패해도 요청은 저장된다.
// 계획: mydocs/plans/2026-11-10-app-ai-mcp-parity.md

import { prisma } from "@/lib/db"
import { ACTIVE_MEMBER_WHERE } from "@/lib/active-members"
import { createNotification } from "@/lib/notifications"
import { notifyDevelopers } from "@/lib/notify-recipients"
import { clientEnvLine, sanitizeClientEnv } from "@/lib/client-env"
import type { Prisma } from "@/generated/prisma/client"

import {
  FEATURE_DONE_NOTIFY_TYPE,
  doneEntityId,
  doneNoticeText,
  isFeatureStatus,
  type DoneNotice,
  type FeatureStatus,
} from "@/lib/feature-requests-shared"
export { FEATURE_STATUSES, FEATURE_STATUS_LABEL, isFeatureStatus, type FeatureStatus } from "@/lib/feature-requests-shared"
export { FEATURE_DONE_NOTIFY_TYPE, doneNoticeText, parseDoneNotice, type DoneNotice } from "@/lib/feature-requests-shared"
export { featureNoText, featureRequestNo } from "@/lib/feature-requests-shared"

/** 알림 종류 — lib/schemas/notification.ts notificationHref 가 관리 화면으로 잇는다 */
export const FEATURE_NOTIFY_TYPE = "feature_request"
export const FEATURE_ADMIN_PATH = "/settings/feature-requests"

const TITLE_MAX = 80
const TEXT_MAX = 2000

/**
 * 묶기 키 — 대소문자 · 공백 · 문장부호 · 끝의 「기능」「해줘」 같은 꼬리를 걷어 낸 제목.
 * 「사진 일괄 다운로드 기능」 과 「사진 일괄다운로드」 는 같은 요청이다.
 */
export function featureKey(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFC")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .replace(/(기능|추가|지원|해줘|해주세요|필요|요청)+$/u, "")
}

export interface FeatureInput {
  title: string
  detail: string
  attempted: string
}

/** 도구 입력을 다듬는다 — 문제가 있으면 problem */
export function parseFeatureInput(args: Record<string, unknown>): FeatureInput & { problem?: string } {
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "")
  const title = s(args.title, TITLE_MAX)
  const detail = s(args.detail, TEXT_MAX)
  const attempted = s(args.attempted, TEXT_MAX)
  const problem = !title ? "요청 제목(title)이 비어 있습니다" : !detail ? "무엇이 필요한지(detail)가 비어 있습니다" : featureKey(title) === "" ? "제목에 글자가 없습니다" : undefined
  return { title, detail, attempted, ...(problem ? { problem } : {}) }
}

/** 같은 키의 열린 묶음 — 카드(미리보기)와 저장이 같은 판정을 쓴다 */
export async function findOpenFeature(title: string) {
  return prisma.featureRequest.findFirst({
    where: { key: featureKey(title), status: { not: "DONE" } },
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true, count: true, status: true },
  })
}

export interface SubmitCtx {
  userId: string
  userName: string
  roomId?: string | null
  runId?: string | null
  /** 메일 본문의 대화 링크 앞부분 — 없으면 경로만 */
  base?: string
  /** 보낸 사람의 사용 환경 — 화면이 보낸 값 그대로 넘기면 여기서 허용 목록으로 거른다 */
  env?: unknown
  /** 옴니스 대화가 아닌 곳에서 왔으면 그곳 — 「앱 정보의 문의·의견 보내기」(app/api/feedback). 메일에 「옴니스가 해 본 것」 대신 적는다 */
  via?: string
}

/** 저장하고 개발자에게 알린다. 같은 요청이면 묶는다 */
export async function submitFeatureRequest(input: FeatureInput, ctx: SubmitCtx): Promise<{ id: string; merged: boolean; count: number; notified: { app: number; mail: boolean } }> {
  const open = await findOpenFeature(input.title)
  const env = sanitizeClientEnv(ctx.env)
  const entry = {
    requesterId: ctx.userId, roomId: ctx.roomId ?? null, runId: ctx.runId ?? null, detail: input.detail, attempted: input.attempted || null,
    ...(env ? { env: env as Prisma.InputJsonValue } : {}),
  }
  const saved = open
    ? await prisma.featureRequest.update({
        where: { id: open.id },
        data: { count: { increment: 1 }, entries: { create: entry } },
        select: { id: true, count: true, title: true },
      })
    : await prisma.featureRequest.create({
        data: { key: featureKey(input.title), title: input.title, entries: { create: entry } },
        select: { id: true, count: true, title: true },
      })

  const merged = Boolean(open)
  const head = merged ? `기능 요청 (같은 요청 ${saved.count}번째): ${saved.title}` : `새 기능 요청: ${saved.title}`
  const roomPath = ctx.roomId ? `/chat/${ctx.roomId}` : null

  const notified = await notifyDevelopers({
    type: FEATURE_NOTIFY_TYPE,
    title: head,
    content: `${ctx.userName}: ${input.detail.slice(0, 120)}`,
    // entityId 를 묶음 id 로 — 같은 묶음 알림은 기기에서 서로 덮는다
    entityId: saved.id,
    mailSubject: `[Omnis] ${head}`,
    mailBody: [
      head,
      "",
      `요청한 사람: ${ctx.userName}`,
      `필요한 것: ${input.detail}`,
      ctx.via ? `보낸 곳: ${ctx.via}` : `옴니스가 해 본 것: ${input.attempted || "(없음)"}`,
      env ? `사용 환경: ${clientEnvLine(env)}` : "",
      roomPath ? `대화: ${ctx.base ?? ""}${roomPath} (요청한 사람만 열 수 있습니다)` : "",
      `관리: ${ctx.base ?? ""}${FEATURE_ADMIN_PATH}`,
    ].filter((l) => l !== "").join("\n"),
  })
  return { id: saved.id, merged, count: saved.count, notified }
}

/** 완료 알림을 받을 사람 — 그 묶음에 요청을 남긴 재직 계정, 바꾸는 사람은 뺀다 */
export async function requesterIds(requestId: string, exceptUserId: string): Promise<string[]> {
  const rows = await prisma.featureRequestEntry.findMany({
    where: { requestId, requesterId: { not: exceptUserId }, requester: ACTIVE_MEMBER_WHERE },
    select: { requesterId: true },
    distinct: ["requesterId"],
  })
  return rows.map((r) => r.requesterId)
}

/**
 * 상태 바꾸기. 완료로 「넘어갈 때」 notice 가 있으면 요청한 사람에게 알린다.
 * 넘어감은 조건부 updateMany 로 잡는다 — 이미 완료인 것을 다시 눌러도, 두 탭에서 함께 눌러도 알림은 한 번이다.
 */
export async function changeFeatureStatus(
  id: string,
  status: FeatureStatus,
  actorId: string,
  notice?: DoneNotice | null,
): Promise<{ found: boolean; title: string; notified: number }> {
  const row = await prisma.featureRequest.findUnique({ where: { id }, select: { title: true } })
  if (!row) return { found: false, title: "", notified: 0 }
  if (status !== "DONE") {
    await prisma.featureRequest.update({ where: { id }, data: { status } })
    return { found: true, title: row.title, notified: 0 }
  }
  const moved = await prisma.featureRequest.updateMany({ where: { id, status: { not: "DONE" } }, data: { status } })
  if (moved.count === 0 || !notice) return { found: true, title: row.title, notified: 0 }

  const text = doneNoticeText(row.title, notice)
  let notified = 0
  for (const uid of await requesterIds(id, actorId)) {
    try {
      await createNotification(uid, FEATURE_DONE_NOTIFY_TYPE, text.title, text.content, doneEntityId(id, notice.link))
      notified++
    } catch (err) {
      console.error("[feature-requests] 완료 알림 실패", id, err)
    }
  }
  return { found: true, title: row.title, notified }
}

/** 완료 알림의 「답장」 — 그 요청을 남긴 사람만. 같은 곳(기능 요청)에 `[답장] 제목` 으로 쌓는다 */
export async function featureForReply(requestId: string, userId: string): Promise<{ title: string } | null> {
  return prisma.featureRequest.findFirst({
    where: { id: requestId, status: "DONE", entries: { some: { requesterId: userId } } },
    select: { title: true },
  })
}

export interface FeatureRow {
  id: string
  title: string
  status: FeatureStatus
  count: number
  createdAt: Date
  updatedAt: Date
  entries: { id: string; requesterId: string; detail: string; attempted: string | null; roomId: string | null; env: unknown; createdAt: Date; requester: { name: string; isActive: boolean; staffProfile: { employment: string } | null } }[]
}

/** 관리 화면 목록 — 새로 · 검토 먼저, 최근 순 */
export async function listFeatureRequests(): Promise<FeatureRow[]> {
  const rows = await prisma.featureRequest.findMany({
    orderBy: [{ updatedAt: "desc" }],
    take: 200,
    include: { entries: { orderBy: { createdAt: "desc" }, take: 20, include: { requester: { select: { name: true, isActive: true, staffProfile: { select: { employment: true } } } } } } },
  })
  const rank: Record<string, number> = { NEW: 0, REVIEW: 1, DONE: 2 }
  return rows
    .map((r) => ({ ...r, status: (isFeatureStatus(r.status) ? r.status : "NEW") as FeatureStatus }))
    .sort((a, b) => rank[a.status] - rank[b.status])
}
