// 채팅방 — 누가 어느 방을 읽는지, 메신저 왼쪽 목록에 무엇이 오는지.
// 계획: mydocs/plans/2026-10-28-omnis-messenger-agent.md (1단계 채팅방 모델)
//
// 방 종류(ChatRoomKind)
//   COMPANY  전사방 — 구성원 모두. 참여자 행이 없다
//   TASK     업무방 — 표가 없다. taskId 로 묶인 글을 목록이 방처럼 보여 준다(id 는 업무 id)
//   OMNIS_DM 옴니스 1:1 — 만든 사람만
//   GROUP    단톡방 — 사람끼리. 참여자만(lib/chat-people.ts)
//   DM       사람끼리 1:1 — 두 사람만. 같은 두 사람의 방은 하나(dmKey). 나와의 대화도 이 종류다(dmKey 나:나, 참여자 나뿐)
import { hasRobotMark } from "@/lib/robot-mark"
import { prisma, prismaAll } from "@/lib/db"
import { canSeeTask, TASK_ACCESS_SELECT, taskParticipantWhere } from "@/lib/task-visibility"
import type { Prisma } from "@/generated/prisma/client"
import { SYSTEM_USER_ID } from "@/lib/system-user"
import { EXTERNAL_SPEAKER_SELECT, externalSpeakerLabel } from "@/lib/external-speaker"
import { attachmentPreview, filterRooms, hiddenFromList, normalizeQuery, parseRoomKey, READ_BASELINE_KEY, roomKeyOf, type ChatFolderView } from "@/lib/chat-list"
import { ensureReadBaseline, listFolders } from "@/lib/chat-prefs"
import { sharedLabel } from "@/lib/omnis-session-share-rules"
import { groupFaceNames, omnisFaceNames, peopleRoomTitle } from "@/lib/chat-people-rules"
import { kakaoMissingAttachment, missingAttachmentLabel } from "@/lib/kakao-placeholder"
import { attachAwareText, visibleBody } from "@/lib/attachment-text"
import { principalFor } from "@/lib/access/principal"

/** 「전체」 팀 채팅. 채팅 패널 · 업무 생성 · MCP 가 이 id 로 쓴다 */
export const COMPANY_ROOM_ID = "default-room"

/**
 * 모두가 읽는 글 — 전사방 글과 공개 업무의 업무방(TASK) 글. 옴니스 1:1 · 단톡 글은 그 방 참여자만 읽는다.
 * 방을 가리지 않고 글을 모으는 곳(피드 · 색인 · 지표)은 이 조건을 붙인다.
 * 「참여자만」 업무(Task.visibility = MEMBERS)에 묶인 글은 어느 방에 있든 빠진다 — 참여자는 visibleMessageWhere 의 업무 갈래로 본다(2026-12-28).
 * AND 하나로 감싼다 — 펼쳐 쓰는 곳({ ...PUBLIC_MESSAGE_WHERE, OR }) 의 OR · NOT 과 부딪치지 않게
 */
export const PUBLIC_MESSAGE_WHERE = {
  AND: [{ room: { kind: { in: ["COMPANY", "TASK"] } } }, { NOT: { task: { visibility: "MEMBERS" } } }],
} satisfies Prisma.ChatMessageWhereInput

/**
 * 업무의 스레드를 이루는 글 — 전사방(옛 업무 글 · 카톡 이식)과 업무방. 단톡방 · 1:1 에서 이어 온 글은 그 방 참여자만이라 넣지 않는다.
 * 업무를 볼 수 있는지(lib/task-visibility.ts) 먼저 확인한 자리에서 taskId 와 함께 쓴다(업무방 화면 · 재구성 입력)
 */
export const TASK_THREAD_WHERE = { room: { kind: { in: ["COMPANY", "TASK"] } } } satisfies Prisma.ChatMessageWhereInput

/** 전달한 글(lib/chat-forward.ts)을 뺀다 — 업무 카드 재구성 · 분류 · 지식과 기록 제안은 원래 글에서 한 번만 한다 */
export const NOT_FORWARDED_WHERE = { forward: { is: null } } satisfies Prisma.ChatMessageWhereInput

/**
 * 방 화면 한 칸이 보여 주는 글 — 업무방(taskId)이면 그 업무 스레드 전부, 아니면 업무방에서 처음 쓴 글(threadOnly)을 뺀다.
 * 업무 스레드는 두 방에 걸쳐 있다 — 옛 업무 글 · 카톡 이식은 전사방(default-room), 2026-12-28 부터 새로 쓰는 글은 업무방(TASK, id = 업무 id).
 * 그래서 업무방이면 roomId 를 undefined 로 덮는다 — 부르는 쪽은 `{ roomId, ...roomViewWhere(taskId) }` 처럼 roomId 뒤에 펼친다(Prisma 는 undefined 칸을 조건으로 보지 않는다).
 * 업무를 볼 수 있는지(lib/task-access-server.ts canReadTaskId)는 부르는 쪽이 먼저 본다.
 * 사람 방 · 옴니스 방 글은 threadOnly 가 늘 false 라 붙여도 달라지지 않는다. AI 근거 · 색인은 이 조건을 쓰지 않는다
 */
export function roomViewWhere(taskId?: string | null) {
  return taskId ? { roomId: undefined, taskId, ...TASK_THREAD_WHERE } : { threadOnly: false }
}

/**
 * 이 사람이 읽을 수 있는 글 — roomAccess 와 같은 규칙을 Prisma where 로(전사방이거나 지금 참여자인 방).
 * 업무 카드는 전원이 보지만 카드에 연결된 글은 방 권한을 따른다. 카톡 이식이 참여자 전용 방 글을 카드에 잇는다.
 */
export function visibleMessageWhere(userId: string) {
  return {
    OR: [
      PUBLIC_MESSAGE_WHERE,
      // 사람 방 · 옴니스 방 — 지금 참여자. 업무방 참여자 행은 알림용이라 읽기 권한에 쓰지 않는다
      { room: { kind: { in: ["DM", "GROUP", "OMNIS_DM"] }, members: { some: { userId } } } },
      // 「참여자만」 업무의 스레드 — 그 업무의 지시자 · 담당자
      { AND: [TASK_THREAD_WHERE, { task: taskParticipantWhere(userId) }] },
    ],
  } satisfies Prisma.ChatMessageWhereInput
}

export type RoomAccess = "ok" | "missing" | "forbidden"

/**
 * 방을 읽고 쓸 수 있는가. 없는 방은 missing — 새 DB 에서 default-room 이 아직 없을 수 있어 호출자가 정한다.
 * 인턴: 전사방은 grant room 일 때만, 아니면 `taskId` 가 인턴 범위 안 업무일 때 그 업무 스레드만(부르는 쪽은 taskId 로 글을 거른다).
 * 참여자 방은 직원과 같다(lib/access/principal.ts)
 */
export async function roomAccess(roomId: string, userId: string, opts: { taskId?: string | null } = {}): Promise<RoomAccess> {
  const [room, principal] = await Promise.all([
    prisma.chatRoom.findUnique({
      where: { id: roomId },
      select: { kind: true, members: { where: { userId }, select: { userId: true } } },
    }),
    principalFor(userId),
  ])
  if (!room) return "missing"
  if (principal.kind === "none") return "forbidden"
  if (room.kind === "TASK") {
    // 업무방(id = 업무 id) — 그 업무를 볼 수 있으면. 인턴은 범위 안 업무만
    if (principal.kind === "intern" && !principal.scope.taskIds.has(roomId)) return "forbidden"
    const task = await prismaAll.task.findUnique({ where: { id: roomId }, select: TASK_ACCESS_SELECT })
    return task && canSeeTask(task, userId) ? "ok" : "forbidden"
  }
  if (room.kind === "COMPANY") {
    if (principal.kind === "staff") return "ok"
    if (principal.scope.grantedRoomIds.has(roomId)) return "ok"
    return opts.taskId && principal.scope.taskIds.has(opts.taskId) ? "ok" : "forbidden"
  }
  return room.members.length > 0 ? "ok" : "forbidden"
}

// ─── 목록 ────────────────────────────────────────────────

export interface RoomListItem {
  /** 주소에 쓰는 id. 업무방은 업무 id */
  id: string
  /** 읽음 · 즐겨찾기 · 폴더가 쓰는 방 키 — room:<id> · task:<taskId> (lib/chat-list.ts) */
  key: string
  kind: "COMPANY" | "TASK" | "OMNIS_DM" | "GROUP" | "DM"
  /** 1:1 은 상대 이름(보는 사람마다 다르다) */
  name: string
  /** 마지막 글 시각(ISO). 글이 없으면 방을 만든 시각 */
  lastAt: string
  /** 마지막 글 한 줄 — 「보낸 사람: 내용」 */
  preview: string | null
  /** 업무방만 */
  slug?: string
  status?: string
  /** 업무방만 — 규칙 폴더가 본다. 프로젝트 폴더는 projectId, 내 업무 폴더는 mine(담당 · 지시) */
  projectId?: string | null
  mine?: boolean
  /** 안 읽은 글 수 — 셈법은 lib/chat-list.ts countsAsUnread */
  unread: number
  favorite: boolean
  /** 이 방의 채팅 푸시를 껐다 — 목록에 종 꺼짐 표시 */
  muted: boolean
  /** 단톡방만 — 나를 포함한 지금 참여자 수. 기기에 저장해 둔 옛 목록에는 없다 */
  memberCount?: number
  /** 목록 사진에 겹쳐 그릴 참여자 이름(나 빼고) — 단톡방은 최대 둘, 여럿이 쓰는 옴니스 방은 하나. 이 방 참여자에게만 간다 */
  faceNames?: string[]
  /** 옴니스 세션만 — 방에 공유된 세션이면 그 방 이름(보는 사람 기준), 사람 공유로 받았으면 「주인님」. 목록에 「공유됨 · …」 */
  sharedFrom?: string
  /** 마지막 글이 옴니스의 시스템 글(맨 앞 🤖 표식)이다 — 목록은 미리보기 앞에 옴니스 아이콘(표식은 미리보기 글에서 뗀다) */
  previewByOmnis?: boolean
  /** 옴니스가 먼저 말 거는 방(lib/omnis-inbox.ts) — 지우기 · 숨기기를 두지 않는다 */
  inbox?: true
}

export interface RoomList {
  omnis: RoomListItem[]
  company: RoomListItem[]
  tasks: RoomListItem[]
  /** 사람끼리 방 — 1:1(DM) · 단톡방(GROUP) */
  groups: RoomListItem[]
  /** 내 폴더(순서대로). 남의 폴더는 오지 않는다 */
  folders: ChatFolderView[]
  /** 검색어가 있으면 그 말로 거른 결과다 */
  query: string | null
}

/** 목록에 보일 업무방 수. 오래된 업무 스레드는 업무 탭에서 연다 — 즐겨찾기 · 폴더에 넣은 업무방은 이 수와 상관없이 온다 */
const TASK_ROOM_LIMIT = 30
/** 검색할 때 업무방은 최근 30개에 묶지 않고 이름 · 슬러그 · 마지막 글로 이만큼까지 찾는다 */
const TASK_SEARCH_LIMIT = 50
const PREVIEW_MAX = 60

/**
 * 목록 한 줄 미리보기. 시스템 표식은 사람이 읽을 말로, 옴니스 답의 마크다운 기호(**, #, 표 칸, 각주)는 뗀다.
 * 글 없이 사진 · 파일만 있으면 「사진」 · 「파일」 — 카톡 자리표시를 뺀 이식 글과 앱에서 사진만 보낸 글이 이 꼴이다
 */
export function previewText(content: string, kind: string, files: { mimeType: string }[] = [], sourceId?: string | null): string {
  if (kind === "TASK_CREATED" || content.startsWith("__TASK_CREATED__")) return "업무가 생성되었습니다"
  // 카톡에서 옮겼지만 첨부 실물이 없는 글 — 자리표시(`3 photos` · `File: 이름`) 대신 화면의 흐린 칸과 같은 이름
  const missing = sourceId ? kakaoMissingAttachment({ sourceId, content, files }) : null
  if (missing) return missingAttachmentLabel(missing)
  // 옛 화면이 첨부만 보낼 때 넣던 「[파일 N개 첨부]」 는 글이 아니다 — 첨부 이름(「파일 4개」)으로
  const flat = visibleBody(content)
    // 맨 앞 🤖 표식은 글에서 떼고, 목록은 옴니스 아이콘을 앞에 둔다(previewByOmnis · room-list.tsx)
    .replace(/^\u{1F916}\uFE0F?\s*/u, "")
    .replace(/\*\*|__|`|^#{1,6}\s+|\|/gm, "")
    .replace(/\s?\[\d+(?:\s*[,，~–-]\s*\d+)*\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
  // 첨부 목록을 안 받은 자리(업무방)는 자리글의 숫자로
  if (!flat) return attachmentPreview(files) || attachAwareText(content).trim()
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX)}…` : flat
}

function authorLabel(authorId: string, name: string): string {
  return authorId === SYSTEM_USER_ID ? "옴니스" : name
}

type TaskHead = {
  taskId: string; createdAt: Date; content: string; kind: string; authorId: string; authorName: string
  name: string; slug: string; status: string; projectId: string | null; mine: boolean
}

/**
 * 업무마다 마지막 글 하나. 보관한 업무는 뺀다.
 * `taskIds` 가 있으면 그 업무만, `pattern` 이 있으면 업무 이름 · 슬러그 · 마지막 글 · 보낸 사람으로 거른다.
 * 조건은 SQL 조각(Prisma.sql)이 아니라 매개변수로 넘긴다 — next dev(webpack) 에서는 조각이 jsonb 매개변수로 직렬화돼
 * 「argument of AND must be type boolean, not type jsonb」 로 실패했다(tsx 에서는 통과한다).
 */
function taskHeads(userId: string, opts: { taskIds?: string[]; pattern?: string; limit: number }) {
  const ids = opts.taskIds ?? null
  const pattern = opts.pattern ?? null
  return prisma.$queryRaw<TaskHead[]>`
    SELECT * FROM (
      SELECT DISTINCT ON (m."taskId")
             m."taskId", m."createdAt", m.content, m.kind::text AS kind, m."authorId", u.name AS "authorName",
             t.name, t.slug, t.status::text AS status, t."projectId",
             -- 내 업무 폴더 기준 — 업무 탭의 i-assigned(지시) · i-own(담당)과 같다
             (t."instructorId" = ${userId}
              OR EXISTS (SELECT 1 FROM "TaskAssignee" a WHERE a."taskId" = t.id AND a."userId" = ${userId})) AS mine
        FROM "ChatMessage" m
        JOIN "Task" t ON t.id = m."taskId"
        JOIN "User" u ON u.id = m."authorId"
        JOIN "ChatRoom" r ON r.id = m."roomId"
       WHERE m."taskId" IS NOT NULL AND m."deletedAt" IS NULL AND t.archived = false AND r.kind IN ('COMPANY', 'TASK')
         -- 「참여자만」 업무는 그 업무 참여자에게만(lib/task-visibility.ts)
         AND (t.visibility = 'PUBLIC' OR t."instructorId" = ${userId}
              OR EXISTS (SELECT 1 FROM "TaskAssignee" a2 WHERE a2."taskId" = t.id AND a2."userId" = ${userId}))
         AND (${ids}::text[] IS NULL OR m."taskId" = ANY(${ids}::text[]))
       ORDER BY m."taskId", m."createdAt" DESC
    ) last
    WHERE ${pattern}::text IS NULL
       OR last.name ILIKE ${pattern}::text OR last.slug ILIKE ${pattern}::text
       OR last.content ILIKE ${pattern}::text OR last."authorName" ILIKE ${pattern}::text
    ORDER BY last."createdAt" DESC
    LIMIT ${opts.limit}`
}

/** 규칙 폴더 하나가 끌어오는 업무방 수 상한(최근에 고친 업무부터). 넘는 것은 검색으로 찾는다 */
const RULE_TASK_LIMIT = 200

/** 업무방이 있는 업무 — 전사방(옛 업무 글) · 업무방에 지우지 않은 글이 하나라도 있다. 상한을 글 없는 업무가 먹지 않게 */
const HAS_ROOM = { some: { deletedAt: null, room: { kind: { in: ["COMPANY" as const, "TASK" as const] } } } }

/** 내 규칙 폴더(내 업무 · 프로젝트)에 드는 업무 id. 보관한 업무는 뺀다(업무방 목록과 같다) */
async function ruleFolderTaskIds(userId: string, folders: ChatFolderView[]): Promise<string[]> {
  const wantMine = folders.some((f) => f.rule === "MY_TASKS")
  const projectIds = folders.flatMap((f) => (f.rule === "PROJECT" && f.projectId ? [f.projectId] : []))
  const [mine, inProjects] = await Promise.all([
    // 내 업무는 참여자라 「참여자만」 업무도 든다
    wantMine
      ? prismaAll.task.findMany({
          where: { archived: false, messages: HAS_ROOM, OR: [{ instructorId: userId }, { assignees: { some: { userId } } }] },
          orderBy: { updatedAt: "desc" },
          take: RULE_TASK_LIMIT,
          select: { id: true },
        })
      : [],
    projectIds.length
      ? prisma.task.findMany({
          where: { archived: false, messages: HAS_ROOM, projectId: { in: projectIds } },
          orderBy: { updatedAt: "desc" },
          take: RULE_TASK_LIMIT * projectIds.length,
          select: { id: true },
        })
      : [],
  ])
  return [...mine, ...inProjects].map((t) => t.id)
}

/** ILIKE 에 넣을 글자 — `%` · `_` · `\` 를 이스케이프한다(Prisma 의 contains 도, 날 SQL 도 해 주지 않는다) */
function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

/**
 * 안 읽은 글 수 — 방 키마다. 규칙의 정본은 lib/chat-list.ts countsAsUnread 이고 SQL 이 같은 규칙을 센다:
 * 지운 글 · 내 글 제외, 시스템 계정 글은 옴니스 1:1 방에서만 센다, 그 방을 읽은 시각(없으면 기준 시각) 뒤의 글.
 */
async function unreadCounts(userId: string, roomIds: string[], taskIds: string[], baseline: Date): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const [byRoom, byTask] = await Promise.all([
    roomIds.length === 0
      ? []
      : prisma.$queryRaw<{ key: string; n: number }[]>`
          SELECT 'room:' || m."roomId" AS key, COUNT(*)::int AS n
            FROM "ChatMessage" m
            JOIN "ChatRoom" r ON r.id = m."roomId"
            LEFT JOIN "ChatRoomPref" p ON p."userId" = ${userId} AND p."roomKey" = 'room:' || m."roomId"
           WHERE m."roomId" = ANY(${roomIds}::text[]) AND m."deletedAt" IS NULL AND m."authorId" <> ${userId}
             AND (m."authorId" <> ${SYSTEM_USER_ID} OR r.kind = 'OMNIS_DM')
             AND NOT m."threadOnly"
             AND m."createdAt" > COALESCE(p."lastReadAt", ${baseline})
           GROUP BY m."roomId"`,
    taskIds.length === 0
      ? []
      : prisma.$queryRaw<{ key: string; n: number }[]>`
          SELECT 'task:' || m."taskId" AS key, COUNT(*)::int AS n
            FROM "ChatMessage" m
            JOIN "ChatRoom" r ON r.id = m."roomId" AND r.kind IN ('COMPANY', 'TASK')
            LEFT JOIN "ChatRoomPref" p ON p."userId" = ${userId} AND p."roomKey" = 'task:' || m."taskId"
           WHERE m."taskId" = ANY(${taskIds}::text[]) AND m."deletedAt" IS NULL AND m."authorId" <> ${userId}
             AND m."authorId" <> ${SYSTEM_USER_ID}
             AND m."createdAt" > COALESCE(p."lastReadAt", ${baseline})
           GROUP BY m."taskId"`,
  ])
  for (const r of [...byRoom, ...byTask]) out.set(r.key, r.n)
  return out
}

/**
 * 내 방 목록. 검색어(`q`)가 있으면 방 이름 · 업무 이름 · 슬러그 · 마지막 글 미리보기로 거른다 — 칩과 상관없이 전체에서.
 * 남의 1:1 방은 어느 경우에도 오지 않는다(참여자 조건).
 */
export async function listRooms(userId: string, opts: { q?: string } = {}): Promise<RoomList> {
  const query = opts.q ? normalizeQuery(opts.q) : ""
  // 인턴 — 전사방은 grant room 만, 업무방은 범위 안 업무만(최근 업무방 · 검색 · 즐겨찾기 · 규칙 폴더 모두)
  const principal = await principalFor(userId)
  const intern = principal.kind === "intern" ? principal.scope : null
  const inScope = (ids: string[]) => (intern ? ids.filter((id) => intern.taskIds.has(id)) : ids)
  const scopedIds = intern ? [...intern.taskIds] : undefined
  const [baseline, prefs, folders] = await Promise.all([
    ensureReadBaseline(userId),
    prisma.chatRoomPref.findMany({ where: { userId, roomKey: { not: READ_BASELINE_KEY } }, select: { roomKey: true, favorite: true, hiddenAt: true, muted: true } }),
    listFolders(userId),
  ])
  const favorites = new Set(prefs.filter((p) => p.favorite).map((p) => p.roomKey))
  const mutedKeys = new Set(prefs.filter((p) => p.muted).map((p) => p.roomKey))
  // 지운 옴니스 대화 · 숨긴 사람 1:1 (숨긴 뒤 새 글이 오면 다시 보인다 — lib/chat-list.ts hiddenFromList)
  const hidden = new Map(prefs.flatMap((p) => (p.hiddenAt ? [[p.roomKey, p.hiddenAt.toISOString()] as const] : [])))

  // 최근 30개 밖이라도 즐겨찾기 · 수동 폴더에 넣은 업무방, 규칙 폴더(내 업무 · 프로젝트)에 드는 업무방은
  // 목록에 와야 칩에서 보인다. 규칙 폴더 쪽은 업무 수가 많을 수 있어 RULE_TASK_LIMIT 개까지
  const ruleTaskIds = query ? [] : await ruleFolderTaskIds(userId, folders)
  const pinnedTaskIds = inScope([
    ...new Set([
      ...[...favorites, ...folders.flatMap((f) => f.roomKeys)]
        .map(parseRoomKey)
        .filter((k): k is { type: "task"; id: string } => k?.type === "task")
        .map((k) => k.id),
      ...ruleTaskIds,
    ]),
  ])

  const [mine, companyRooms, recentTasks, pinnedTasks] = await Promise.all([
    // 내가 참여한 방(옴니스 1:1 · 사람끼리 1:1 · 단톡) — 최근 글 순
    prisma.chatRoom.findMany({
      where: { kind: { in: ["OMNIS_DM", "GROUP", "DM"] }, members: { some: { userId } } },
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      take: 100,
      select: {
        id: true, kind: true, name: true, dmKey: true, createdAt: true, lastMessageAt: true, inboxOfUserId: true,
        // 공유 세션(@옴니스)이면 연 방 — 「공유됨 · 방 이름」. 1:1 은 상대 이름이라 참여자도 읽는다
        originRoom: { select: { kind: true, name: true, dmKey: true, members: { select: { user: { select: { id: true, name: true } } } } } },
        // 사람 공유로 받은 세션은 「공유됨 · 주인님」 — 주인은 인계로 바뀔 수 있다(lib/omnis-session-share.ts)
        createdById: true,
        createdBy: { select: { name: true } },
        // 1:1 이름(상대 이름) · 단톡방과 여럿이 쓰는 옴니스 방의 겹친 사진 · 단톡방 인원 수. 방마다 묻지 않고 이 질의 하나로 읽는다
        members: {
          orderBy: [{ joinedAt: "asc" }, { userId: "asc" }],
          select: { user: { select: { id: true, name: true } } },
        },
        messages: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { content: true, kind: true, sourceId: true, authorId: true, author: { select: { name: true } }, externalSpeaker: EXTERNAL_SPEAKER_SELECT, files: { select: { mimeType: true }, take: 20 } },
        },
      },
    }),
    // 전사방은 여러 경로가 글을 써서 lastMessageAt 을 믿지 않는다 — 최신 글을 직접 읽는다
    prisma.chatRoom.findMany({
      where: { kind: "COMPANY", ...(intern ? { id: { in: [...intern.grantedRoomIds] } } : {}) },
      select: {
        id: true, name: true, createdAt: true,
        messages: {
          // 업무방에서 처음 쓴 글은 전사방 마지막 글로 띄우지 않는다(roomViewWhere)
          where: { deletedAt: null, threadOnly: false },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { content: true, kind: true, sourceId: true, createdAt: true, authorId: true, author: { select: { name: true } }, files: { select: { mimeType: true }, take: 20 } },
        },
      },
    }),
    query ? taskHeads(userId, { taskIds: scopedIds, pattern: likePattern(query), limit: TASK_SEARCH_LIMIT }) : taskHeads(userId, { taskIds: scopedIds, limit: TASK_ROOM_LIMIT }),
    pinnedTaskIds.length === 0 || query
      ? ([] as TaskHead[])
      : taskHeads(userId, { taskIds: pinnedTaskIds, limit: pinnedTaskIds.length }),
  ])

  const omnis: RoomListItem[] = []
  const groups: RoomListItem[] = []
  for (const r of mine) {
    const last = r.messages[0]
    const people = r.members.map((m) => m.user)
    const item: RoomListItem = {
      id: r.id,
      key: roomKeyOf({ kind: r.kind, id: r.id }),
      kind: r.kind,
      name: peopleRoomTitle(r, people, userId),
      lastAt: (r.lastMessageAt ?? r.createdAt).toISOString(),
      preview: last ? `${last.externalSpeaker ? externalSpeakerLabel(last.externalSpeaker) : authorLabel(last.authorId, last.author.name)}: ${previewText(last.content, last.kind, last.files, last.sourceId)}` : null,
      ...(last && hasRobotMark(last.content) ? { previewByOmnis: true } : {}),
      unread: 0,
      favorite: false,
      muted: false,
      ...(r.kind === "GROUP" ? { memberCount: people.length, faceNames: groupFaceNames(people, userId) } : {}),
      ...(r.kind === "OMNIS_DM" ? { ...sharedFromOf(r, userId), ...omnisFaceNames(people, userId, r.createdById) } : {}),
      ...(r.inboxOfUserId ? { inbox: true as const } : {}),
    }
    if (hiddenFromList(item, hidden.get(item.key) ?? null)) continue
    if (r.kind === "OMNIS_DM") omnis.push(item)
    else groups.push(item)
  }

  const company: RoomListItem[] = companyRooms
    .map((r) => {
      const last = r.messages[0]
      return {
        id: r.id,
        key: roomKeyOf({ kind: "COMPANY", id: r.id }),
        kind: "COMPANY" as const,
        name: r.name,
        lastAt: (last?.createdAt ?? r.createdAt).toISOString(),
        preview: last ? `${authorLabel(last.authorId, last.author.name)}: ${previewText(last.content, last.kind, last.files, last.sourceId)}` : null,
        ...(last && hasRobotMark(last.content) ? { previewByOmnis: true } : {}),
        unread: 0,
        favorite: false,
        muted: false,
      }
    })
    // 「전체」 를 맨 위에 — 카톡 이식으로 생긴 다른 전사방이 있어도 팀 채팅이 먼저다
    .sort((a, b) => (a.id === COMPANY_ROOM_ID ? -1 : b.id === COMPANY_ROOM_ID ? 1 : b.lastAt.localeCompare(a.lastAt)))

  const seenTasks = new Set<string>()
  const tasks: RoomListItem[] = []
  for (const t of [...recentTasks, ...pinnedTasks]) {
    if (seenTasks.has(t.taskId)) continue
    seenTasks.add(t.taskId)
    tasks.push({
      id: t.taskId,
      key: roomKeyOf({ kind: "TASK", id: t.taskId }),
      kind: "TASK",
      name: t.name,
      slug: t.slug,
      status: t.status,
      projectId: t.projectId,
      mine: t.mine,
      lastAt: t.createdAt.toISOString(),
      preview: `${authorLabel(t.authorId, t.authorName)}: ${previewText(t.content, t.kind)}`,
      ...(hasRobotMark(t.content) ? { previewByOmnis: true } : {}),
      unread: 0,
      favorite: false,
      muted: false,
    })
  }

  // 검색 — 업무방은 SQL 이 이미 걸렀다. 나머지는 미리보기까지 만든 뒤 같은 규칙(matchesRoomQuery)으로
  const pick = (rows: RoomListItem[]) => (query ? filterRooms(rows, query) : rows)
  const result = { omnis: pick(omnis), company: pick(company), tasks, groups: pick(groups) }

  const all = [...result.omnis, ...result.company, ...result.tasks, ...result.groups]
  const counts = await unreadCounts(
    userId,
    all.filter((r) => r.kind !== "TASK").map((r) => r.id),
    result.tasks.map((r) => r.id),
    baseline,
  )
  for (const r of all) {
    r.unread = counts.get(r.key) ?? 0
    r.favorite = favorites.has(r.key)
    r.muted = mutedKeys.has(r.key)
  }

  return { ...result, folders, query: query || null }
}

/** 옴니스 세션의 공유 표시 — 방 공유면 방 이름, 남이 공유해 준 세션이면 「주인님」. 내 개인 세션은 없음 */
function sharedFromOf(
  r: {
    createdById: string | null
    createdBy: { name: string } | null
    originRoom: { kind: string; name: string; dmKey: string | null; members: { user: { id: string; name: string } }[] } | null
  },
  userId: string,
): { sharedFrom?: string } {
  const label = sharedLabel({
    viewerId: userId,
    ownerId: r.createdById,
    ownerName: r.createdBy?.name ?? null,
    originTitle: r.originRoom ? peopleRoomTitle(r.originRoom, r.originRoom.members.map((m) => m.user), userId) : null,
  })
  return label ? { sharedFrom: label } : {}
}
