import { z } from "zod"

/** 구독할 때 브라우저가 함께 보내는 기기 값 — lib/push-device.ts classifyDevice 가 쓴다 */
export const DeviceHintsSchema = z.object({
  maxTouchPoints: z.number().int().min(0).max(64).nullish(),
  standalone: z.boolean().nullish(),
  screenMin: z.number().int().min(0).max(10_000).nullish(),
})

export const SubscriptionSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  device: DeviceHintsSchema.optional(),
})

/** 「이 기기에서 쓰는 중」 신호. active=false 는 화면이 가려지거나 잠겨 쓰는 중이 아니게 됐다는 뜻 */
export const PresenceSchema = z.object({
  endpoint: z.string().url().max(1000).nullish(),
  active: z.boolean().default(true),
})

/** 설정 › 알림 받는 기기 — 순서 바꾸기 또는 켜기 · 끄기 */
export const DevicePatchSchema = z.union([
  z.object({ order: z.array(z.string().uuid()).min(1).max(50) }),
  z.object({ id: z.string().uuid(), enabled: z.boolean() }),
])

export const ReceivedSchema = z.object({ sid: z.string().uuid() })

export const PushTestSchema = z.object({ deviceId: z.string().uuid().optional() }).default({})
