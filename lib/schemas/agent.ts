import { z } from "zod"
import { AskOmnisRoomSchema, AttachFileIdsSchema, ChatClientIdSchema, CreateOmnisRoomSchema } from "@/lib/schemas/chat-room"

// 에이전트 API 입력 — 화면(components/messenger/omnis-room.tsx)과 라우트(app/api/agent/**)가 같은 규칙을 쓴다

/** 질문에 붙이는 파일 — 사람 방 글과 같은 규칙(lib/schemas/chat-room.ts AttachFileIdsSchema) */
export const AgentFileIdsSchema = AttachFileIdsSchema

/** 새 대화 · 방에 묻기는 2단계와 같은 글 규칙 + 첨부 */
export const StartAgentRoomSchema = CreateOmnisRoomSchema.extend({ fileIds: AgentFileIdsSchema.optional(), clientId: ChatClientIdSchema.optional() })
export const AgentTurnSchema = z.union([
  AskOmnisRoomSchema.options[0].extend({ fileIds: AgentFileIdsSchema.optional(), clientId: ChatClientIdSchema.optional() }),
  AskOmnisRoomSchema.options[1],
])

/** 입력 큐에 넣기 · 고치기 */
export const AgentEnqueueSchema = CreateOmnisRoomSchema.extend({ fileIds: AgentFileIdsSchema.optional(), clientId: ChatClientIdSchema })
export const AgentQueueEditSchema = CreateOmnisRoomSchema

/** 확인 카드 — planHash 는 화면이 받은 카드의 해시. 서버의 것과 다르면 승인하지 않는다 */
export const DecideAgentStepSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  planHash: z.string().regex(/^[0-9a-f]{64}$/, "잘못된 제안 해시입니다"),
  /** [확인] 을 누른 기기의 사용 환경 — 서버가 sanitizeClientEnv 로 다시 거른다(lib/client-env.ts) */
  env: z.unknown().optional(),
})

// ─── 옴니스 세션 공유 · 인계(2026-11-11, lib/omnis-session-share.ts) ─────────
const userId = z.string().min(1).max(64)
/** 공유 — 사람들 또는 방 하나 */
export const ShareSessionSchema = z.union([
  z.object({ userIds: z.array(userId).min(1, "공유할 사람을 골라 주세요").max(50) }),
  z.object({ roomId: z.string().min(1).max(64) }),
])
/** 공유 해제 — 한 사람 · 방 공유 · 모두 */
export const UnshareSessionSchema = z.union([
  z.object({ userId }),
  z.object({ room: z.literal(true) }),
  z.object({ all: z.literal(true) }),
])
/** 인계 — 넘겨받을 사람 */
export const HandoverSessionSchema = z.object({ userId })
