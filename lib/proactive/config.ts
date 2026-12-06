// 스위치 — OMNIS_PROACTIVE(off | on) · 받는 사람 proactive.users 는 lib/flags.ts(Global Config → 환경변수 → off, 30초 캐시).
// 한도 proactive.limits 는 여기서 읽는다. 계획: mydocs/plans/2026-12-04-omnis-proactive-pr3.md · 2026-12-04-remote-flags.md
import { readSetting } from "@/lib/app-settings"
import { flag, people } from "@/lib/flags"
import { parseLimits, type ProactiveLimits } from "./rules"

export const USERS_SETTING = "proactive.users"
export const LIMITS_SETTING = "proactive.limits"

export type ProactiveMode = "off" | "on"

export async function proactiveMode(): Promise<ProactiveMode> {
  return (await flag("OMNIS_PROACTIVE")) === "on" ? "on" : "off"
}

export const proactiveOn = async () => (await proactiveMode()) === "on"

/** 받는 사람 id — 문자열 배열이 아니면 아무도 없다 */
export function parseUsers(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string" && v.length > 0) : []
}

export async function proactiveUsers(): Promise<string[]> {
  if (!(await proactiveOn())) return []
  return (await people(USERS_SETTING)).ids
}

/** 이 사람이 받는가 — off 면 DB 를 읽지 않고 false */
export async function receivesProactive(userId: string): Promise<boolean> {
  if (!(await proactiveOn())) return false
  return (await proactiveUsers()).includes(userId)
}

export async function proactiveLimits(): Promise<ProactiveLimits> {
  return parseLimits(await readSetting(LIMITS_SETTING))
}
