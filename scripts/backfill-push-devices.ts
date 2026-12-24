/**
 * 기존 푸시 구독에 기기 종류 · 이름을 채운다(2026-12-24, 마이그레이션 20261224100000_push_device_routing).
 *
 * 구독 때 보낸 기기 값(터치 지점 수)이 없는 옛 행이라 userAgent 만으로 가른다(lib/push-device.ts).
 * 그래서 Macintosh 로 보고한 iPad 는 여기서 PC 로 적힌다 — 그 iPad 에서 옴니스를 한 번 열면
 * 화면이 기기 값과 함께 다시 등록해 태블릿으로 바뀐다(components/push-presence.tsx).
 * deviceKind 가 이미 있는 행은 건드리지 않는다. 순서(rank)는 채우지 않는다 — 기본 순서를 쓴다.
 *
 *   npx tsx scripts/backfill-push-devices.ts            # 건식: 무엇을 바꿀지만 보인다(기본)
 *   npx tsx scripts/backfill-push-devices.ts --apply    # 실제로 쓴다. 운영은 정우창 확인 뒤
 *
 * DATABASE_URL 이 가리키는 DB 에 쓴다. endpoint 는 도메인만 출력한다.
 */
import { PrismaClient } from "../generated/prisma"
import { classifyDevice } from "../lib/push-device"

const apply = process.argv.includes("--apply")
const prisma = new PrismaClient()

async function main() {
  const db = (process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]+@/, "://***@").split("?")[0]
  console.log(`${apply ? "적용" : "건식"} · ${db}`)

  const rows = await prisma.pushSubscription.findMany({
    where: { deviceKind: null },
    select: { id: true, userId: true, endpoint: true, userAgent: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  })
  const users = new Map(
    (await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } })).map(
      (u) => [u.id, u.name]
    )
  )

  for (const r of rows) {
    const d = classifyDevice(r.userAgent)
    console.log(
      [r.id.slice(0, 8), users.get(r.userId) ?? r.userId.slice(0, 8), new URL(r.endpoint).host, d.kind, d.name, r.createdAt.toISOString().slice(0, 10)].join(" | ")
    )
    if (apply) await prisma.pushSubscription.update({ where: { id: r.id }, data: { deviceKind: d.kind, deviceName: d.name } })
  }
  console.log(`${rows.length}건 ${apply ? "채움" : "채울 예정(--apply 로 적용)"}`)
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
