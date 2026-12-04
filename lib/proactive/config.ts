// 스위치 — env OMNIS_PROACTIVE(off | on, 없으면 off) + AppSetting proactive.users(받는 사람) · proactive.limits(한도).
// off 면 DB 를 읽지 않고 끝난다. 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md
import { readSetting } from "@/lib/app-settings"
import { parseLimits, type ProactiveLimits } from "./rules"

export const USERS_SETTING = "proactive.users"
export const LIMITS_SETTING = "proactive.limits"

export type ProactiveMode = "off" | "on"

export function proactiveMode(): ProactiveMode {
  return process.env.OMNIS_PROACTIVE?.trim().toLowerCase() === "on" ? "on" : "off"
}

export const proactiveOn = () => proactiveMode() === "on"

/** 받는 사람 id — 문자열 배열이 아니면 아무도 없다 */
export function parseUsers(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && v.length > 0) : []
}

export async function proactiveUsers(): Promise<string[]> {
  if (!proactiveOn()) return []
  return parseUsers(await readSetting(USERS_SETTING))
}

/** 이 사람이 받는가 — off 면 DB 를 읽지 않고 false */
export async function receivesProactive(userId: string): Promise<boolean> {
  if (!proactiveOn()) return false
  return (await proactiveUsers()).includes(userId)
}

export async function proactiveLimits(): Promise<ProactiveLimits> {
  return parseLimits(await readSetting(LIMITS_SETTING))
}
