/**
 * proxy.ts 가 DB 를 읽는 코드(lib/auth 의 authProxy → jwt 콜백 prisma)를 부르면, proxy 번들(webpack entry 이름 proxy)에
 * Prisma 엔진이 실려야 한다. 빠지면 운영에서 화면 요청마다 「Query Engine for runtime "rhel-openssl-3.0.x"」 로
 * 프로세스가 죽는다(2026-12-14~17). 로컬 dev · next start 는 디스크에서 엔진을 찾아 드러나지 않는다.
 * 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dirname, "..")
const proxy = readFileSync(join(root, "proxy.ts"), "utf8")
const config = readFileSync(join(root, "next.config.mjs"), "utf8")

test("proxy 가 lib/auth 를 부르면 next.config 의 추적 포함에 proxy 엔진 줄이 있다", () => {
  if (!/from\s+["']@\/lib\/auth["']/.test(proxy)) return
  const line = config.split("\n").find((l) => /^\s*["']?proxy["']?\s*:/.test(l))
  assert.ok(line, "outputFileTracingIncludes 에 proxy 키가 없다")
  assert.match(line!, /generated\/prisma\/\*\*\/\*\.node/)
})
