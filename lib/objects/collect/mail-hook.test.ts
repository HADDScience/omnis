// 글마다 처리의 메일 원천이 「어느 길로 가져와도」 걸리는가. 실행: pnpm test:unit — DB 없이.
// 2026-12-15: 메일 탭 라우트(/api/mail/sync)에만 걸려 있어 nav 점(/api/mail/unread)이 먼저 가져간 메일 25통을 놓쳤다
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { withMailCollect } from "./mail"

const before = { startedAt: new Date("2026-12-15T05:00:00Z"), folders: ["INBOX", "SENT"] }

test("새로 저장한 메일이 있으면 응답 뒤에 한 번 건다 — 가져오기 전 상태를 넘긴다", async () => {
  const order: string[] = []
  const deferred: string[] = []
  let task: (() => Promise<unknown>) | null = null
  const out = await withMailCollect(
    "u1",
    async () => {
      order.push("sync")
      return { added: 2, remaining: 0, flagged: 0 }
    },
    {
      before: async (id) => {
        order.push(`before:${id}`)
        return before
      },
      after: async (id, b) => {
        order.push(`after:${id}:${b.folders.join(",")}`)
      },
      defer: (label, fn) => {
        deferred.push(label)
        task = fn
      },
    }
  )
  assert.deepEqual(out, { added: 2, remaining: 0, flagged: 0 })
  assert.deepEqual(deferred, ["collect:mail"])
  // 응답 뒤에 돈다 — 가져오기 결과를 돌려줄 때까지는 처리하지 않는다
  assert.deepEqual(order, ["before:u1", "sync"])
  await task!()
  assert.deepEqual(order, ["before:u1", "sync", "after:u1:INBOX,SENT"])
})

test("새 메일이 없거나 대상이 아니면 걸지 않는다", async () => {
  const deferred: string[] = []
  const defer = (label: string) => void deferred.push(label)
  await withMailCollect("u1", async () => ({ added: 0 }), { before: async () => before, defer })
  await withMailCollect("u1", async () => ({ added: 3 }), { before: async () => null, defer })
  assert.deepEqual(deferred, [])
})

test("응답 뒤 처리를 걸다 실패해도 가져오기 결과는 그대로", async () => {
  const err = console.error
  const lines: unknown[][] = []
  console.error = (...a: unknown[]) => void lines.push(a)
  try {
    const out = await withMailCollect("u1", async () => ({ added: 1 }), {
      before: async () => before,
      defer: () => {
        throw new Error("boom")
      },
    })
    assert.deepEqual(out, { added: 1 })
    assert.equal(lines.length, 1)
    assert.match(String(lines[0][0]), /\[collect:mail\]/)
  } finally {
    console.error = err
  }
})

/** 저장소의 .ts 파일 — node_modules · generated 밖 */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "generated" || name.startsWith(".")) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

test("메일을 저장하는 곳은 syncMailOnce 하나뿐이고, syncMail 이 withMailCollect 로 감싼다", () => {
  const root = process.cwd()
  const writers = ["app", "lib"]
    .flatMap((d) => sources(join(root, d)))
    .filter((p) => /mailMessage\.(create|createMany|upsert)\(/.test(readFileSync(p, "utf8")))
    .map((p) => p.slice(root.length + 1))
  assert.deepEqual(writers, ["lib/mail/service.ts"])
  const src = readFileSync(join(root, "lib/mail/service.ts"), "utf8")
  const syncMail = src.slice(src.indexOf("export function syncMail("), src.indexOf("function inChain"))
  assert.match(syncMail, /withMailCollect\(userId, \(\) => syncMailOnce\(userId, opts\)\)/)
  // 저장은 syncMailOnce 안에서만
  const once = src.slice(src.indexOf("async function syncMailOnce("))
  const onceEnd = once.indexOf("\n}\n")
  assert.match(once.slice(0, onceEnd), /mailMessage\.createMany\(/)
  assert.equal((src.match(/mailMessage\.(create|createMany|upsert)\(/g) ?? []).length, 1)
  // syncMailOnce 를 직접 부르는 곳은 syncMail 뿐
  assert.equal((src.match(/syncMailOnce\(/g) ?? []).length, 2)
})
