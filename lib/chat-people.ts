// 사람끼리 대화(5단계) — 1:1(DM) · 단톡방(GROUP) 을 만들고, 열고, 초대하고, 나가고, 글을 쓴다.
// 순수 규칙: lib/chat-people-rules.ts · 결정과 실측: mydocs/working/2026-10-29-omnis-agent.md 「5단계」
//
// 이 방들의 글은 참여자만 본다. 그래서 전사방 글쓰기(lib/chat-post.ts)를 타지 않는다 — 그 길은
// 업무 연결 · AI 재구성 · 사내 지식 색인(임베딩) · 업무 알림을 붙인다. 여기서는 저장 · 방 시각 · 참여자 채팅 푸시 · 멘션 알림만 한다.
// 옴니스는 이 방들에 들어가지 않는다(@옴니스 호출도 이번 범위 밖, 작업지시자 결정 2026-10-29).
import { attachAwareText } from "@/lib/attachment-text"
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db"
import type { Prisma } from "@/generated/prisma/client"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { createNotification } from "@/lib/notifications"
import { queueChatPush } from "@/lib/chat-push"
import { roomKeyOf } from "@/lib/chat-list"
import { checkAttachable } from "@/lib/file-access"
import type { PeopleRoomView } from "@/lib/chat-people-rules"
import { defaultGroupName, dmKeyOf, renameNotice, isSelfDmKey, mentionedMembers, peopleRoomTitle, planPeopleRoom, SELF_ROOM_TITLE, selfDmKeyOf } from "@/lib/chat-people-rules"
import { ACTIVE_MEMBER_WHERE, isActiveMember } from "@/lib/active-members"
import { postNotice, syncSessionMembers } from "@/lib/omnis-mention-notice"
import { queueCollect } from "@/lib/objects/collect"

export type PeopleResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string }
const fail = (status: number, error: string) => ({ ok: false as const, status, error })

const PEOPLE_KINDS = ["DM", "GROUP"] as const

/** 고를 수 있는 사람 — 로그인할 수 있는 구성원. 시스템 계정(isActive=false)은 빠진다 */
async function activeMembers(ids: string[]): Promise<Map<string, string>> {
  const rows = await prisma.user.findMany({
    where: { id: { in: ids, not: SYSTEM_USER_ID }, ...ACTIVE_MEMBER_WHERE },
    select: { id: true, name: true },
  })
  return new Map(rows.map((u) => [u.id, u.name]))
}

/** 아직 만들지 않은 방 — 화면이 임시로 그린다. 첫 글을 보낼 때 그 글과 함께 만든다(startPeopleRoom) */
export interface PeopleDraft {
  kind: "DM" | "GROUP"
  self: boolean
  /** 저장할 이름(단톡방은 고른 이름이나 참여자 이름 나열) */
  name: string
  /** 화면 머리 — 1:1 은 상대 이름 */
  title: string
  members: { id: string; name: string }[]
}

/** 누구와 — 나와의 대화(self) 또는 고른 사람들(1명이면 1:1, 2명 이상이면 단톡방) */
export type PeopleTarget = { self: true } | { userIds: string[]; name?: string }

export type PeopleMessageInput = { content: string; replyToId?: string | null; fileIds?: string[]; clientId?: string | null; pushText?: string }

type Started =
  | { roomId: string; kind: "DM" | "GROUP"; existing: boolean; message: PeopleMessage | null }
  | { draft: PeopleDraft }

/** 만들 방 — 열쇠(1:1 · 나와의 대화)와 저장할 모양 */
type Plan = { kind: "DM" | "GROUP"; self: boolean; dmKey: string | null; name: string; members: { id: string; name: string }[] }

async function planTarget(me: { id: string; name: string }, target: PeopleTarget): Promise<PeopleResult<Plan>> {
  if ("self" in target) {
    return { ok: true, value: { kind: "DM", self: true, dmKey: selfDmKeyOf(me.id), name: SELF_ROOM_TITLE, members: [{ id: me.id, name: me.name }] } }
  }
  const others = target.userIds.filter((id) => id !== me.id)
  const names = await activeMembers(others)
  const plan = planPeopleRoom(me.id, target.userIds, new Set(names.keys()))
  if ("error" in plan) return fail(400, plan.error)
  if (plan.kind === "DM") {
    const other = { id: plan.otherId, name: names.get(plan.otherId) ?? "" }
    // 화면은 보는 사람마다 상대 이름을 쓴다(peopleRoomTitle). 저장 이름은 두 사람 — 운영 DB 를 읽을 때 알아보게
    return { ok: true, value: { kind: "DM", self: false, dmKey: dmKeyOf(me.id, plan.otherId), name: `${me.name}, ${other.name}`, members: [{ id: me.id, name: me.name }, other] } }
  }
  const otherIds = plan.memberIds.filter((id) => id !== me.id)
  const name = target.name?.trim() || defaultGroupName(otherIds.map((id) => names.get(id) ?? ""), me.name)
  const members = plan.memberIds.map((id) => ({ id, name: id === me.id ? me.name : (names.get(id) ?? "") }))
  return { ok: true, value: { kind: "GROUP", self: false, dmKey: null, name, members } }
}

/** 이미 있는 1:1 · 나와의 대화 — 목록에서 숨겼으면 다시 보이게(숨김은 내 목록 정리일 뿐 방을 지운 것이 아니다) */
async function existingDm(dmKey: string, userId: string): Promise<string | null> {
  const found = await prisma.chatRoom.findUnique({ where: { dmKey }, select: { id: true } })
  if (!found) return null
  await prisma.chatRoomPref.updateMany({ where: { userId, roomKey: `room:${found.id}`, hiddenAt: { not: null } }, data: { hiddenAt: null } })
  return found.id
}

/**
 * 「사람과 대화」 — 방은 첫 글과 함께 생긴다(카카오톡 · 슬랙처럼). 빈 방이 DB 에 남지 않는다.
 * - 이미 있는 1:1 · 나와의 대화면 그 방을 연다(message 가 있으면 그 방에 글을 쓴다).
 * - 없는 방에 message 가 없으면 아무것도 만들지 않고 임시 방(draft)만 돌려준다 — 화면은 그것을 그리고, 글 없이 떠나면 남는 것이 없다.
 * - message 가 있으면 방 · 참여자 · 첫 글 · 첨부를 한 트랜잭션으로 만든다. 1:1 을 둘이 동시에 만들면 dmKey 유일 제약이 하나만 남기고, 늦은 쪽 글은 그 방에 붙는다.
 */
export async function startPeopleRoom(
  me: { id: string; name: string },
  target: PeopleTarget,
  message?: PeopleMessageInput,
): Promise<PeopleResult<Started>> {
  const planned = await planTarget(me, target)
  if (!planned.ok) return planned
  const plan = planned.value
  const postTo = async (roomId: string, existing: boolean): Promise<PeopleResult<Started>> => {
    if (!message) return { ok: true, value: { roomId, kind: plan.kind, existing, message: null } }
    const room = await loadPeopleRoom(roomId, me.id)
    if (!room) return fail(404, "방을 찾을 수 없습니다")
    const posted = await postPeopleMessage(me, room, message)
    return posted.ok ? { ok: true, value: { roomId, kind: plan.kind, existing, message: posted.message } } : posted
  }
  if (plan.dmKey) {
    const found = await existingDm(plan.dmKey, me.id)
    if (found) return postTo(found, true)
  }
  if (!message) {
    const title = plan.self ? SELF_ROOM_TITLE : plan.kind === "DM" ? plan.members[1].name : plan.name
    return { ok: true, value: { draft: { kind: plan.kind, self: plan.self, name: plan.name, title, members: plan.members } } }
  }
  const view: PeopleRoomView = {
    id: randomUUID(), kind: plan.kind, self: plan.self, name: plan.name,
    title: plan.self ? SELF_ROOM_TITLE : plan.kind === "DM" ? plan.members[1].name : plan.name,
    members: plan.members, activeMembers: plan.members,
  }
  try {
    const posted = await postPeopleMessage(me, view, message, { create: { kind: plan.kind, name: plan.name, dmKey: plan.dmKey } })
    return posted.ok ? { ok: true, value: { roomId: view.id, kind: plan.kind, existing: false, message: posted.message } } : posted
  } catch (e) {
    // 그사이 상대가 같은 1:1 을 먼저 만들었다 — 그 방에 쓴다
    if (plan.dmKey && (e as { code?: string } | null)?.code === "P2002") {
      const again = await existingDm(plan.dmKey, me.id)
      if (again) return postTo(again, true)
    }
    throw e
  }
}

/**
 * 「나와의 대화」 를 연다(없으면 만든다) — API 용(POST /api/chat/self-room: 파일을 올릴 방이 먼저 필요한 호출).
 * 화면은 이 길을 쓰지 않는다 — 임시 방을 그리고 첫 글과 함께 만든다(startPeopleRoom)
 */
export async function openSelfRoom(me: { id: string }): Promise<{ roomId: string; kind: "DM"; existing: boolean }> {
  const dmKey = selfDmKeyOf(me.id)
  const found = await existingDm(dmKey, me.id)
  if (found) return { roomId: found, kind: "DM", existing: true }
  try {
    const room = await prisma.chatRoom.create({
      data: { kind: "DM", dmKey, name: SELF_ROOM_TITLE, createdById: me.id, members: { create: [{ userId: me.id, lastReadAt: new Date() }] } },
      select: { id: true },
    })
    return { roomId: room.id, kind: "DM", existing: false }
  } catch (e) {
    const again = (e as { code?: string } | null)?.code === "P2002" ? await existingDm(dmKey, me.id) : null
    if (again) return { roomId: again, kind: "DM", existing: true }
    throw e
  }
}

export type { PeopleRoomView }

/** 내가 참여한 사람끼리 방. 아니면 null — 호출자가 404 로 답한다(있는지조차 알리지 않는다) */
export async function loadPeopleRoom(roomId: string, userId: string): Promise<PeopleRoomView | null> {
  const room = await prisma.chatRoom.findFirst({
    where: { id: roomId, kind: { in: [...PEOPLE_KINDS] }, members: { some: { userId } } },
    select: {
      id: true, kind: true, name: true, dmKey: true,
      members: { orderBy: { joinedAt: "asc" }, select: { user: { select: { id: true, name: true, isActive: true, staffProfile: { select: { employment: true } } } } } },
    },
  })
  if (!room || (room.kind !== "DM" && room.kind !== "GROUP")) return null
  const members = room.members.map(({ user: { id, name } }) => ({ id, name }))
  const activeMembers = room.members.filter((m) => isActiveMember(m.user)).map(({ user: { id, name } }) => ({ id, name }))
  return { id: room.id, kind: room.kind, self: isSelfDmKey(room.dmKey), name: room.name, title: peopleRoomTitle(room, members, userId), members, activeMembers }
}

/**
 * 단톡방 이름 바꾸기 — 참여자 누구나. 1:1 은 이름이 상대 이름이라 바꾸지 않는다.
 * 비우면 참여자 이름 나열(만들 때 기본 이름과 같은 규칙)로 돌아간다. 바꾸면 방에 안내 한 줄을 남긴다(시스템 글 · 푸시 없음)
 */
export async function renamePeopleRoom(roomId: string, me: { id: string; name: string }, name: string): Promise<PeopleResult<{ name: string; changed: boolean }>> {
  const room = await loadPeopleRoom(roomId, me.id)
  if (!room) return fail(404, "방을 찾을 수 없습니다")
  if (room.kind !== "GROUP") return fail(400, "1:1 대화는 이름을 바꿀 수 없어요")
  const next = name.trim() || defaultGroupName(room.members.filter((m) => m.id !== me.id).map((m) => m.name), me.name)
  if (next === room.name) return { ok: true, value: { name: next, changed: false } }
  await prisma.chatRoom.update({ where: { id: roomId }, data: { name: next } })
  await postNotice(roomId, renameNotice(me.name, next), null)
  return { ok: true, value: { name: next, changed: true } }
}

/** 단톡방에 초대 — 참여자 누구나. 이미 있는 사람은 건너뛴다. 1:1 에는 초대하지 않는다(새 단톡방을 만든다) */
export async function invitePeople(roomId: string, userId: string, userIds: string[]): Promise<PeopleResult<{ added: number }>> {
  const room = await loadPeopleRoom(roomId, userId)
  if (!room) return fail(404, "방을 찾을 수 없습니다")
  if (room.kind !== "GROUP") return fail(400, "1:1 대화에는 초대할 수 없어요. 「사람과 대화」 에서 단톡방을 만들어 주세요")
  const wanted = [...new Set(userIds)].filter((id) => !room.members.some((m) => m.id === id))
  if (wanted.length === 0) return { ok: true, value: { added: 0 } }
  const names = await activeMembers(wanted)
  if (names.size !== wanted.length) return fail(400, "고를 수 없는 사람이 들어 있습니다")
  const res = await prisma.chatRoomMember.createMany({ data: wanted.map((id) => ({ roomId, userId: id })), skipDuplicates: true })
  // 이 방에서 연 옴니스 세션도 함께 — 세션 권한은 방 참여자 그대로다
  await syncSessionMembers(roomId)
  return { ok: true, value: { added: res.count } }
}

/**
 * 단톡방 나가기. 참여자 행을 지우면 그 순간부터 방 · 글 · 검색 · 목록에서 사라진다(참여자 조건).
 * 내 방 설정(읽음 · 즐겨찾기)과 내 수동 폴더에 넣어 둔 이 방도 함께 지운다 — 다시 초대받으면 새로 시작한다.
 * 마지막 사람이 나가도 방과 글은 지우지 않는다(아무도 열 수 없다).
 */
export async function leavePeopleRoom(roomId: string, userId: string): Promise<PeopleResult<null>> {
  const room = await loadPeopleRoom(roomId, userId)
  if (!room) return fail(404, "방을 찾을 수 없습니다")
  if (room.kind !== "GROUP") return fail(400, "1:1 대화는 나갈 수 없어요")
  const key = roomKeyOf({ kind: "GROUP", id: roomId })
  await prisma.$transaction([
    prisma.chatRoomMember.delete({ where: { roomId_userId: { roomId, userId } } }),
    prisma.chatRoomPref.deleteMany({ where: { userId, roomKey: key } }),
    prisma.chatFolderRoom.deleteMany({ where: { roomKey: key, folder: { userId } } }),
  ])
  // 나간 사람은 이 방에서 연 옴니스 세션도 더는 못 본다
  await syncSessionMembers(roomId)
  return { ok: true, value: null }
}

const MESSAGE_INCLUDE = {
  author: { select: { id: true, name: true } },
  task: { select: { id: true, name: true, slug: true } },
  files: { select: { id: true, name: true, path: true, size: true, mimeType: true }, orderBy: { createdAt: "asc" } },
  replyTo: { select: { id: true, content: true, deletedAt: true, _count: { select: { files: true } }, author: { select: { name: true } } } },
} satisfies Prisma.ChatMessageInclude

type PeopleMessage = Prisma.ChatMessageGetPayload<{ include: typeof MESSAGE_INCLUDE }>

/** 알림 한 줄에 보일 본문 길이 */
const NOTIFY_PREVIEW = 80

/** 트랜잭션 안에서 첨부를 잡지 못했다 — 그사이 다른 글에 붙었다. 글까지 되돌린다 */
class AttachRace extends Error {}

/**
 * 사람끼리 방에 글 하나. 업무 연결 · 재구성 · 색인 · ChatMention 을 하지 않는다 — 방 밖으로 내용이 나가는 길이 그것들이다.
 * 답장 대상은 **같은 방의 글**만 받는다(다른 방 글 id 를 넣어 인용으로 끌어오지 못하게).
 * `@이름` 이 이 방 참여자면 그 사람에게만 알림(chat_mention → /chat/<방>)을 보낸다.
 * fileIds — scope=private 로 올린 내 파일만 붙는다(lib/file-access.ts checkAttachable). 붙은 뒤에는 이 방 참여자만 본다.
 * 사진 설명 · 색인을 만들지 않는다(lib/photo-describe.ts · embeddings.ts 가 전사방만 다룬다)
 */
export async function postPeopleMessage(
  me: { id: string; name: string },
  room: PeopleRoomView,
  input: PeopleMessageInput,
  /** 아직 없는 방 — 첫 글과 같은 트랜잭션으로 방 · 참여자를 만든다(startPeopleRoom). room.id · members 가 그대로 쓰인다 */
  opts: { create?: { kind: "DM" | "GROUP"; name: string; dmKey: string | null } } = {},
): Promise<{ ok: true; message: PeopleMessage } | { ok: false; status: number; error: string }> {
  const content = input.content.trim()
  const fileIds = input.fileIds ?? []
  if (fileIds.length) {
    const found = await prisma.file.findMany({ where: { id: { in: fileIds } }, select: { id: true, privateToUserId: true, messageId: true, taskId: true, mimeType: true } })
    const check = checkAttachable(fileIds, found, me.id)
    if (!check.ok) return check
  }
  const replyOk = input.replyToId && !opts.create
    ? !!(await prisma.chatMessage.findFirst({ where: { id: input.replyToId, roomId: room.id }, select: { id: true } }))
    : false
  let message: PeopleMessage
  try {
    message = await prisma.$transaction(async (tx) => {
      if (opts.create) {
        const now = new Date()
        await tx.chatRoom.create({
          data: {
            id: room.id, ...opts.create, createdById: me.id,
            members: { create: room.members.map((m) => ({ userId: m.id, ...(m.id === me.id ? { lastReadAt: now } : {}) })) },
          },
          select: { id: true },
        })
      }
      const created = await tx.chatMessage.create({
        data: { roomId: room.id, authorId: me.id, content, replyToId: replyOk ? input.replyToId! : null, clientId: input.clientId ?? null },
        select: { id: true },
      })
      await tx.chatRoom.update({ where: { id: room.id }, data: { lastMessageAt: new Date() } })
      if (fileIds.length) {
        // 위에서 본 뒤 그사이 다른 글에 붙었으면 잡지 못한다 — 글까지 되돌린다
        const claimed = await tx.file.updateMany({
          where: { id: { in: fileIds }, privateToUserId: me.id, messageId: null, taskId: null },
          data: { messageId: created.id },
        })
        if (claimed.count !== fileIds.length) throw new AttachRace()
      }
      return tx.chatMessage.findUniqueOrThrow({ where: { id: created.id }, include: MESSAGE_INCLUDE })
    })
  } catch (err) {
    if (err instanceof AttachRace) return { ok: false, status: 409, error: "이미 다른 글에 붙은 파일입니다 — 다시 올려 주세요" }
    throw err
  }

  await notifyPeopleRoom(me, room, {
    mentionText: content,
    // 푸시 미리보기 — 회의록처럼 본문이 긴 글은 짧은 제목(pushText)으로
    pushText: input.pushText ?? attachAwareText(content, fileIds.length),
    noticeText: input.pushText ?? content,
  })
  // 수집 입구 — 모든 채팅 글이 들어간다. 원천 밖 방(1:1 · 단톡)은 거르기에서 빠진다(lib/objects/collect/backlog.ts)
  queueCollect(message.id)
  return { ok: true, message }
}

/** 사람 방에 글이 올라왔을 때의 알림 — 참여자 채팅 푸시와 멘션 알림. 보통 글 · 전달한 글(lib/chat-forward.ts)이 같이 쓴다 */
export async function notifyPeopleRoom(
  me: { id: string; name: string },
  room: PeopleRoomView,
  /** mentionText: @이름 을 찾을 글 · noticeText: 멘션 알림에 보일 글(비우면 pushText) */
  input: { mentionText: string; pushText: string; noticeText?: string },
): Promise<void> {
  const targets = mentionedMembers(input.mentionText, room.activeMembers, me.id)
  // 참여자에게 채팅 푸시(벨 없이) — 멘션 받는 사람은 아래 chat_mention 으로 한 번만 울린다
  queueChatPush({
    room: { kind: room.kind, id: room.id, name: room.title, memberIds: room.members.map((m) => m.id) },
    author: me,
    content: input.pushText,
    mentionedUserIds: targets,
  })
  if (targets.length > 0) {
    const where = room.kind === "DM" ? "1:1 대화" : `「${room.title}」`
    const text = input.noticeText ?? input.pushText
    const preview = text.length > NOTIFY_PREVIEW ? `${text.slice(0, NOTIFY_PREVIEW)}…` : text
    await Promise.all(
      targets.map((uid) =>
        createNotification(uid, "chat_mention", `${me.name}님이 ${where}에서 불렀어요`, preview, room.id).catch((e) =>
          console.error("[chat-people] 멘션 알림 실패", e),
        ),
      ),
    )
  }
}
