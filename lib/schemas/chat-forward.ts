import { z } from "zod"
import { FORWARD_COMMENT_MAX } from "@/lib/chat-forward-rules"
import { ChatClientIdSchema } from "@/lib/schemas/chat-room"

export const ForwardMessageSchema = z.object({
  roomId: z.string().min(1, "방을 골라 주세요").max(100),
  comment: z.string().trim().max(FORWARD_COMMENT_MAX, `${FORWARD_COMMENT_MAX}자 이내로 입력해 주세요`).optional(),
  clientId: ChatClientIdSchema.optional(),
})
