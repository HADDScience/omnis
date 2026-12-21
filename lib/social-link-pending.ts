/**
 * 연결 대기 중인 소셜 로그인 — 순수 규칙(시험: social-link-pending.test.ts).
 *
 * 연결 안 된 카카오 · 구글로 들어오면 거절하는 대신, 그 소셜 정보를 서명한 짧은 수명(10분) 쿠키에 담아 두고
 * 로그인 화면이 「옴니스 이름 → 웍스 메일 코드」 로 본인을 확인한다. 코드가 맞으면 그 계정에 이 소셜을 잇는다(lib/auth.ts).
 *
 * 이메일 · 표시명으로 계정을 짐작해 묶지 않는다 — 누구 계정에 이을지는 언제나 코드를 받은 웍스 메일이 정한다.
 * 쿠키는 httpOnly 라 화면 스크립트가 읽지 못하고, 서명이 맞고 10분이 안 지난 것만 받는다.
 */
import { createHmac, timingSafeEqual } from "node:crypto"

export const LINK_COOKIE = "omnis.social-link"
export const LINK_TTL_MS = 10 * 60 * 1000

export interface PendingSocial {
  provider: "google" | "kakao"
  providerAccountId: string
  email: string | null
  /** 만든 시각(ms) */
  at: number
}

const isProvider = (v: unknown): v is PendingSocial["provider"] => v === "google" || v === "kakao"

const sign = (body: string, secret: string) => createHmac("sha256", `social-link:${secret}`).update(body).digest("base64url")

export function encodePending(p: PendingSocial, secret: string): string {
  if (!secret) throw new Error("서명 키가 없다")
  const body = Buffer.from(JSON.stringify(p)).toString("base64url")
  return `${body}.${sign(body, secret)}`
}

/** 서명이 맞고 10분이 안 지났으면 그 소셜, 아니면 null */
export function decodePending(raw: string | null | undefined, secret: string, now = Date.now()): PendingSocial | null {
  if (!raw || !secret) return null
  const dot = raw.lastIndexOf(".")
  if (dot <= 0) return null
  const body = raw.slice(0, dot)
  const a = Buffer.from(raw.slice(dot + 1))
  const b = Buffer.from(sign(body, secret))
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  let p: unknown
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
  } catch {
    return null
  }
  const v = p as Partial<PendingSocial>
  if (!isProvider(v.provider) || typeof v.providerAccountId !== "string" || !v.providerAccountId) return null
  if (typeof v.at !== "number" || v.at > now + 60_000 || now - v.at > LINK_TTL_MS) return null
  return { provider: v.provider, providerAccountId: v.providerAccountId, email: typeof v.email === "string" ? v.email : null, at: v.at }
}

/** 요청의 Cookie 머리에서 한 쿠키 값 — authorize 는 request 만 받는다 */
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null
  for (const part of header.split(";")) {
    const i = part.indexOf("=")
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim())
      } catch {
        return null
      }
    }
  }
  return null
}

/** 로그인 화면 주소 — 소셜 이름과 돌아갈 곳만 싣는다(소셜 이메일 · id 는 주소에 넣지 않는다) */
export function linkLoginPath(provider: PendingSocial["provider"], back: string | null): string {
  const q = new URLSearchParams({ link: provider })
  if (back) q.set("callbackUrl", back)
  return `/login?${q}`
}
