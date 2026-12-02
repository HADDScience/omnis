// 웹 페이지 읽기(web_fetch)의 주소 지킴 — 옴니스 서버가 사내 · 클라우드 내부 주소를 대신 열지 않게(SSRF).
// 순수 함수만 둔다(시험: lib/web/url-guard.test.ts). 실제 연결은 lib/web/fetch-page.ts 가 DNS 로 푼 IP 를 여기서 다시 본다.
import { isIP } from "node:net"

/** 이름만 보고 막는 호스트 — 메타데이터 · 로컬 이름 */
const BLOCKED_NAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /\.lan$/i, /\.home$/i, /\.intranet$/i, /^metadata(\.google\.internal)?$/i, /^metadata\.goog$/i]

/** 사내에서만 쓰는 호스트(환경변수에서) — NAS WebDAV 등. 이름이 공인 DNS 에 있어도 막는다 */
export function internalHosts(env: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = []
  for (const k of ["SYNOLOGY_WEBDAV_URL", "NEXTAUTH_URL", "DATABASE_URL", "POSTGRES_URL_NON_POOLING"]) {
    const v = env[k]
    if (!v) continue
    try {
      const h = new URL(v).hostname.toLowerCase()
      if (h) out.push(h)
    } catch {
      /* 주소가 아니면 건너뛴다 */
    }
  }
  return out
}

function v4(ip: string): number[] | null {
  const p = ip.split(".").map(Number)
  return p.length === 4 && p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? p : null
}

/** 공인 인터넷 주소가 아니면 까닭(사설 · 루프백 · 링크로컬 · 메타데이터 · 예약), 공인이면 null */
export function privateIpReason(ip: string): string | null {
  const kind = isIP(ip)
  if (kind === 4) {
    const [a, b, c] = v4(ip)!
    if (a === 0) return "0.0.0.0/8"
    if (a === 10) return "사설(10/8)"
    if (a === 127) return "루프백"
    if (a === 169 && b === 254) return "링크로컬 · 메타데이터(169.254/16)"
    if (a === 172 && b >= 16 && b <= 31) return "사설(172.16/12)"
    if (a === 192 && b === 168) return "사설(192.168/16)"
    if (a === 100 && b >= 64 && b <= 127) return "CGNAT(100.64/10)"
    if (a === 192 && b === 0 && c === 0) return "예약(192.0.0/24)"
    if (a === 192 && b === 0 && c === 2) return "문서용(192.0.2/24)"
    if (a === 198 && (b === 18 || b === 19)) return "벤치마크(198.18/15)"
    if (a === 198 && b === 51 && c === 100) return "문서용(198.51.100/24)"
    if (a === 203 && b === 0 && c === 113) return "문서용(203.0.113/24)"
    if (a >= 224) return "멀티캐스트 · 예약(224/3)"
    return null
  }
  if (kind === 6) {
    const s = ip.toLowerCase().replace(/^\[|\]$/g, "")
    if (s === "::" || s === "::1") return "루프백 · 미지정"
    // IPv4 가 들어 있는 꼴(::ffff:10.0.0.1 · ::ffff:a00:1) — 안의 IPv4 로 본다
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/) ?? s.match(/^::(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return privateIpReason(mapped[1])
    const hex = s.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
    if (hex) {
      const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16)
      return privateIpReason([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."))
    }
    const first = parseInt(s.split(":")[0] || "0", 16)
    if ((first & 0xfe00) === 0xfc00) return "사설(fc00::/7)"
    if ((first & 0xffc0) === 0xfe80) return "링크로컬(fe80::/10)"
    if ((first & 0xff00) === 0xff00) return "멀티캐스트(ff00::/8)"
    if (s.startsWith("64:ff9b:")) return "NAT64"
    if (s.startsWith("2001:db8:")) return "문서용(2001:db8::/32)"
    if (s.startsWith("fd00:ec2::")) return "메타데이터(AWS)"
    return null
  }
  return "IP 주소가 아님"
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string }

/** 주소 글자만 보고 막을 것 — http(s) · 포트 · 계정 · 내부 이름 · IP 글자 그대로의 사설 주소. DNS 로 푼 뒤의 IP 는 fetch-page 가 다시 본다 */
export function checkUrl(raw: string, env: Record<string, string | undefined> = process.env): UrlCheck {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, reason: "주소 꼴이 아닙니다" }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: `${url.protocol} 주소는 열지 않습니다(http · https 만)` }
  if (url.username || url.password) return { ok: false, reason: "계정이 든 주소는 열지 않습니다" }
  if (url.port && url.port !== "80" && url.port !== "443") return { ok: false, reason: `기본 포트(80 · 443) 밖은 열지 않습니다(${url.port})` }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "")
  if (!host) return { ok: false, reason: "호스트가 없습니다" }
  if (BLOCKED_NAMES.some((r) => r.test(host))) return { ok: false, reason: `내부 이름이라 열지 않습니다(${host})` }
  if (internalHosts(env).includes(host)) return { ok: false, reason: `사내 서버 주소라 열지 않습니다(${host})` }
  if (isIP(host)) {
    const why = privateIpReason(host)
    if (why) return { ok: false, reason: `내부 주소라 열지 않습니다 — ${why}` }
  } else if (!host.includes(".")) {
    return { ok: false, reason: `점 없는 이름은 내부 이름이라 열지 않습니다(${host})` }
  } else if (/^[0-9.]+$/.test(host) || /^0x/i.test(host)) {
    // 10진 · 16진으로 줄여 쓴 IP(2130706433 · 0x7f.1) — 브라우저와 달리 여기서는 받지 않는다
    return { ok: false, reason: "줄여 쓴 IP 주소는 열지 않습니다" }
  }
  return { ok: true, url }
}
