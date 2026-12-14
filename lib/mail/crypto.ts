// 외부 앱 비밀번호 암호화 — AES-256-GCM. 키는 MAIL_CREDENTIAL_KEY(32바이트 base64).
// 저장 모양: base64(iv 12바이트 · tag 16바이트 · 암호문). 서버 전용.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

function key(raw = process.env.MAIL_CREDENTIAL_KEY): Buffer {
  if (!raw) throw new Error("MAIL_CREDENTIAL_KEY 가 없습니다")
  const k = Buffer.from(raw, "base64")
  if (k.length !== 32) throw new Error("MAIL_CREDENTIAL_KEY 는 32바이트(base64)여야 합니다")
  return k
}

export function sealSecret(plain: string, rawKey?: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv("aes-256-gcm", key(rawKey), iv)
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")
}

export function openSecret(sealed: string, rawKey?: string): string {
  const buf = Buffer.from(sealed, "base64")
  const d = createDecipheriv("aes-256-gcm", key(rawKey), buf.subarray(0, 12))
  d.setAuthTag(buf.subarray(12, 28))
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8")
}
