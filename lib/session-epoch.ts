/**
 * 「다른 기기 모두 로그아웃」 — 순수 규칙(시험: session-epoch.test.ts).
 *
 * 세션은 JWT 라 서버에 목록이 없다. 그래서 사람마다 세대(User.sessionEpoch)를 두고 세션에도 세대를 싣는다.
 * 버튼을 누르면 세대가 1 오르고, 세대가 다른 세션은 다음 요청에서 끊긴다(lib/auth.ts jwt 콜백).
 *
 * 누른 기기만 새 세대로 갈아탄다 — 서버가 새 세대에 서명한 증표를 세션 갱신(update)에 실어 보낸다.
 * 증표 없이 세대만 바꿔 달라는 갱신(다른 기기 · 훔친 쿠키가 보낸 것)은 받지 않는다.
 */
import { createHmac, timingSafeEqual } from "node:crypto"

/** 세대를 싣지 않은 세션(이 기능 전에 로그인한 세션)은 0 세대로 본다 */
export const tokenEpoch = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : 0)

export const epochStale = (token: unknown, current: number): boolean => tokenEpoch(token) !== current

export function epochProof(userId: string, epoch: number, secret: string): string {
  if (!secret) throw new Error("서명 키가 없다")
  return createHmac("sha256", `session-epoch:${secret}`).update(`${userId}:${epoch}`).digest("base64url")
}

export function epochProofMatches(userId: string, epoch: number, proof: unknown, secret: string): boolean {
  if (typeof proof !== "string" || !proof || !secret) return false
  const a = Buffer.from(proof)
  const b = Buffer.from(epochProof(userId, epoch, secret))
  return a.length === b.length && timingSafeEqual(a, b)
}
