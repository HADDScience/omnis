/**
 * 인턴 허용 목록(InternGrant) · 역할 바꾸기 — 관리 화면 없이 이 CLI 로만 한다. 설계: omnis-reports/intern-role-design-261209.md §2-5
 *
 *   pnpm run intern:grant   -- --user <이름|all> --kind <kind> --target <id·슬러그·경로> [--note …] [--by <이름>] [--apply]
 *   pnpm run intern:revoke  -- (--id <grantId> | --user … --kind … --target …) [--by <이름>] [--apply]
 *   pnpm run intern:list    -- [--user <이름>]
 *   pnpm run intern:promote -- --user <이름> [--by <이름>] [--apply]
 *
 * kind: knowledge_card(카드 id) · category(분류 id 또는 이름) · nas_folder(NAS 경로) · task(업무 id 또는 슬러그) · room(방 id)
 * 기본은 건식이다 — 대상 DB · 바뀔 줄 · 대상이 실제로 있는지만 보여 준다. --apply 일 때만 쓴다.
 * 운영(Neon)을 가리키면 --prod 를 함께 줘야 쓴다(objects-sync 와 같은 규칙). 운영 실행은 작업지시자 승인 뒤.
 *
 * grant · revoke 는 캐시 없이 다음 요청부터 먹는다(lib/access/principal.ts 가 요청마다 읽는다).
 * 지운 grant 는 행을 지우지 않고 revokedAt 을 채운다. 행동은 관리자 감사 기록(ActivityLog entity=admin)에 한 줄씩 남는다.
 */
import "dotenv/config"
import { prisma } from "@/lib/db"
import { accessExpired, type GrantKind } from "@/lib/access/intern-policy"
import { internScopeFor } from "@/lib/access/principal"
import { grantSpec, lastDayOf, parseArgv, revokeSpec, seoulTime, type Flags } from "@/lib/intern-cli"
import { ADMIN_AUDIT_ENTITY } from "@/lib/login-guard"
import { DEFAULT_TENANT, runForTenant } from "@/lib/tenant"

const { cmd, flags, errors } = parseArgv(process.argv.slice(2))
const APPLY = flags.apply === true
const PROD_OK = flags.prod === true

class Stop extends Error {}
const stop = (msg: string): never => {
  throw new Stop(msg)
}

function target(): { host: string; db: string; prod: boolean } {
  const url = process.env.DATABASE_URL ?? ""
  const m = /@([^/:?]+)(?::\d+)?\/([^?]+)/.exec(url)
  const host = m?.[1] ?? "(알 수 없음)"
  return { host, db: m?.[2] ?? "", prod: host.endsWith("neon.tech") }
}

/** --by — 재직 중인 직원(관리자 · 구성원)만. 비면 시스템 */
async function resolveBy(f: Flags): Promise<{ id: string; name: string } | null> {
  const name = typeof f.by === "string" ? f.by.normalize("NFC").trim() : ""
  if (!name) return null
  const u = await prisma.user.findUnique({ where: { name }, select: { id: true, name: true, role: true, isActive: true } })
  if (!u || !u.isActive || u.role === "INTERN") stop(`--by ${name}: 재직 중인 직원 계정이 아니다`)
  return { id: u!.id, name: u!.name }
}

async function findIntern(name: string) {
  const u = await prisma.user.findUnique({ where: { name }, select: { id: true, name: true, role: true, isActive: true, accessUntil: true } })
  if (!u) stop(`없는 계정: ${name}`)
  if (u!.role !== "INTERN") stop(`${name} 은(는) 인턴이 아니다(역할 ${u!.role})`)
  return u!
}

/** 대상이 실제로 있나 — 있으면 저장할 id 와 보여 줄 이름. 업무는 슬러그, 분류는 이름으로도 찾는다 */
async function resolveTarget(kind: GrantKind, t: string): Promise<{ id: string; label: string } | null> {
  switch (kind) {
    case "task": {
      const r = await prisma.task.findFirst({ where: { OR: [{ id: t }, { slug: t }] }, select: { id: true, name: true, slug: true } })
      return r && { id: r.id, label: `업무 「${r.name}」 #${r.slug}` }
    }
    case "room": {
      const r = await prisma.chatRoom.findUnique({ where: { id: t }, select: { id: true, name: true, kind: true } })
      return r && { id: r.id, label: `방 「${r.name}」 (${r.kind})` }
    }
    case "knowledge_card": {
      const r = await prisma.omnisCard.findUnique({ where: { id: t }, select: { id: true, title: true } })
      return r && { id: r.id, label: `지식 카드 「${r.title}」` }
    }
    case "category": {
      const r = await prisma.omnisCategory.findFirst({ where: { OR: [{ id: t }, { name: t }] }, select: { id: true, name: true } })
      return r && { id: r.id, label: `지식 분류 「${r.name}」` }
    }
    case "nas_folder":
      return { id: t, label: `NAS ${t}` }
  }
}

const who = (userId: string | null, name?: string) => (userId ? name ?? userId : "인턴 전체")

async function grant() {
  const spec = grantSpec(flags)
  if (!spec.ok) return stop(spec.error)
  const g = spec.value
  const user = g.user === "all" ? null : await findIntern(g.user)
  const resolved = await resolveTarget(g.kind, g.target)
  if (!resolved) return stop(`없는 대상: ${g.kind} ${g.target}`)
  const by = await resolveBy(flags)
  const userId = user?.id ?? null

  const dup = await prisma.internGrant.findFirst({ where: { userId, kind: g.kind, target: resolved.id, revokedAt: null }, select: { id: true } })
  if (dup) return stop(`이미 열려 있다(grant ${dup.id}) — 같은 것을 두 번 열지 않는다`)
  if (userId) {
    const forAll = await prisma.internGrant.findFirst({ where: { userId: null, kind: g.kind, target: resolved.id, revokedAt: null }, select: { id: true } })
    if (forAll) console.log(`참고: 인턴 전체에 이미 열려 있다(grant ${forAll.id})`)
  }
  if (user && (!user.isActive || accessExpired(user.accessUntil))) console.log(`참고: ${user.name} 은(는) 지금 로그인할 수 없다(${user.isActive ? "끝나는 날 지남" : "초대 대기 · 비활성"})`)

  console.log(`열 것: ${who(userId, user?.name)} · ${g.kind} · ${resolved.label}${resolved.id !== g.target ? ` (id ${resolved.id})` : ""}${g.note ? ` — ${g.note}` : ""}`)
  if (!APPLY) return console.log("건식 — --apply 를 주면 쓴다")

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.internGrant.create({
      data: { userId, kind: g.kind, target: resolved.id, note: g.note, createdBy: by?.id ?? null },
      select: { id: true },
    })
    await tx.activityLog.create({
      data: {
        userId: by?.id ?? null,
        entity: ADMIN_AUDIT_ENTITY,
        entityId: created.id,
        action: "intern.grant",
        title: `인턴 허용 — ${who(userId, user?.name)} · ${resolved.label}`,
        metadata: { userId, kind: g.kind, target: resolved.id, note: g.note },
      },
    })
    return created
  })
  console.log(`열었다 — grant ${row.id}`)
}

async function revoke() {
  const spec = revokeSpec(flags)
  if (!spec.ok) return stop(spec.error)
  const s = spec.value
  const by = await resolveBy(flags)
  let open: { id: string; userId: string | null; kind: string; target: string }[]
  if ("id" in s) {
    const row = await prisma.internGrant.findUnique({ where: { id: s.id }, select: { id: true, userId: true, kind: true, target: true, revokedAt: true } })
    if (!row) return stop(`없는 grant: ${s.id}`)
    if (row.revokedAt) return stop(`이미 닫혔다(${seoulTime(row.revokedAt)})`)
    open = [row]
  } else {
    const userId = s.user === "all" ? null : (await findIntern(s.user)).id
    // 지워진 업무 · 카드여도 닫을 수 있게 — 찾으면 그 id, 못 찾으면 받은 값 그대로
    const key = (await resolveTarget(s.kind, s.target))?.id ?? s.target
    open = await prisma.internGrant.findMany({ where: { userId, kind: s.kind, target: key, revokedAt: null }, select: { id: true, userId: true, kind: true, target: true } })
    if (!open.length) return stop(`열린 grant 가 없다: ${s.user} · ${s.kind} · ${s.target}`)
  }
  const names = await userNames(open.map((g) => g.userId))
  for (const g of open) {
    const label = (await resolveTarget(g.kind as GrantKind, g.target))?.label ?? `${g.kind} ${g.target}(대상 없음)`
    console.log(`닫을 것: grant ${g.id} — ${who(g.userId, names.get(g.userId ?? ""))} · ${label}`)
  }
  if (!APPLY) return console.log("건식 — --apply 를 주면 쓴다")

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    for (const g of open) {
      const r = await tx.internGrant.updateMany({ where: { id: g.id, revokedAt: null }, data: { revokedAt: now, revokedBy: by?.id ?? null } })
      if (r.count !== 1) throw new Stop(`grant ${g.id} 가 그새 닫혔다 — 아무것도 쓰지 않았다`)
      await tx.activityLog.create({
        data: {
          userId: by?.id ?? null,
          entity: ADMIN_AUDIT_ENTITY,
          entityId: g.id,
          action: "intern.revoke",
          title: `인턴 허용 닫음 — ${who(g.userId, names.get(g.userId ?? ""))} · ${g.kind} ${g.target}`,
          metadata: { userId: g.userId, kind: g.kind, target: g.target },
        },
      })
    }
  })
  console.log(`닫았다 — ${open.length}건`)
}

async function userNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const list = ids.filter((x): x is string => !!x)
  if (!list.length) return new Map()
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } })
  return new Map(rows.map((r) => [r.id, r.name]))
}

async function printGrants(rows: { id: string; kind: string; target: string; note: string | null; createdAt: Date }[], indent: string) {
  if (!rows.length) return console.log(`${indent}(없음)`)
  for (const g of rows) {
    const label = (await resolveTarget(g.kind as GrantKind, g.target))?.label ?? `${g.kind} ${g.target}(대상 없음)`
    console.log(`${indent}${g.id}  ${label}${g.note ? ` — ${g.note}` : ""}  (${seoulTime(g.createdAt)})`)
  }
}

const GRANT_SELECT = { id: true, kind: true, target: true, note: true, createdAt: true } as const

async function list() {
  const name = typeof flags.user === "string" ? flags.user.normalize("NFC").trim() : ""
  const users = await prisma.user.findMany({
    where: name ? { name } : { role: "INTERN" },
    orderBy: { name: "asc" },
    select: { id: true, name: true, role: true, isActive: true, accessUntil: true, inviteLink: { select: { usedAt: true, expiresAt: true } } },
  })
  if (name && !users.length) return stop(`없는 계정: ${name}`)
  if (!users.length) console.log("인턴이 없다")
  const now = new Date()
  for (const u of users) {
    const state = !u.isActive
      ? u.inviteLink && !u.inviteLink.usedAt
        ? u.inviteLink.expiresAt > now
          ? `초대 대기(링크 ${seoulTime(u.inviteLink.expiresAt)} 까지)`
          : "초대 링크 만료"
        : "비활성"
      : accessExpired(u.accessUntil, now)
        ? "끝남"
        : "활성"
    console.log(`\n${u.name} — ${u.role} · ${state} · 마지막 날 ${u.accessUntil ? lastDayOf(u.accessUntil) : "없음"}`)
    if (u.role !== "INTERN") continue
    const [rooms, assigned, created, scope, grants] = await Promise.all([
      prisma.chatRoomMember.count({ where: { userId: u.id, room: { kind: { in: ["DM", "GROUP", "OMNIS_DM"] } } } }),
      prisma.taskAssignee.count({ where: { userId: u.id } }),
      prisma.task.count({ where: { instructorId: u.id } }),
      internScopeFor(u.id),
      prisma.internGrant.findMany({ where: { userId: u.id, revokedAt: null }, orderBy: { createdAt: "asc" }, select: GRANT_SELECT }),
    ])
    console.log(`  기본으로 보이는 것: 든 방 ${rooms} · 맡은 업무 ${assigned} · 만든 업무 ${created} → 볼 수 있는 업무 ${scope.taskIds.size}(하위 포함) · 방 ${scope.roomIds.size} · 카드 ${scope.cardIds.size} · NAS 폴더 ${scope.nasFolders.length}`)
    console.log("  이 사람에게 연 것:")
    await printGrants(grants, "    ")
  }
  const forAll = await prisma.internGrant.findMany({ where: { userId: null, revokedAt: null }, orderBy: { createdAt: "asc" }, select: GRANT_SELECT })
  console.log("\n인턴 전체에 연 것:")
  await printGrants(forAll, "  ")
}

async function promote() {
  const name = typeof flags.user === "string" ? flags.user.normalize("NFC").trim() : ""
  if (!name) return stop("--user <이름> 이 필요하다")
  const u = await findIntern(name)
  const by = await resolveBy(flags)
  console.log(`바꿀 것: ${u.name} — 역할 INTERN → MEMBER · 마지막 날 ${u.accessUntil ? lastDayOf(u.accessUntil) : "없음"} → 없음 (계정 · 기록 · 비밀번호 · 소셜 연결은 그대로)`)
  if (!u.isActive) console.log("참고: 아직 비활성(초대 대기)이다 — 초대 링크를 받으면 직원으로 들어온다")
  if (!APPLY) return console.log("건식 — --apply 를 주면 쓴다")
  await prisma.$transaction([
    prisma.user.update({ where: { id: u.id }, data: { role: "MEMBER", accessUntil: null } }),
    prisma.activityLog.create({
      data: {
        userId: by?.id ?? null,
        entity: ADMIN_AUDIT_ENTITY,
        entityId: u.id,
        action: "intern.promote",
        title: `인턴 → 직원 — ${u.name}`,
        metadata: { from: "INTERN", to: "MEMBER", accessUntil: u.accessUntil?.toISOString() ?? null },
      },
    }),
  ])
  console.log("바꿨다 — 다음 요청부터 직원으로 본다")
}

const COMMANDS: Record<string, () => Promise<unknown>> = { grant, revoke, list, promote }

async function main() {
  if (errors.length) stop(errors.join("\n"))
  const run = cmd ? COMMANDS[cmd] : undefined
  if (!run) stop(`명령은 ${Object.keys(COMMANDS).join(" | ")} 중 하나`)
  const t = target()
  const writes = cmd !== "list"
  console.log(`대상 DB: ${t.host} / ${t.db}${t.prod ? " (운영)" : ""}${writes ? ` · ${APPLY ? "쓰기" : "건식"}` : ""}`)
  if (APPLY && t.prod && !PROD_OK) stop("운영(Neon)이다. 작업지시자 승인 뒤 --prod 를 함께 줘야 쓴다. 중단.")
  await run!()
}

runForTenant(DEFAULT_TENANT, main)
  .catch((e) => {
    console.error(e instanceof Stop ? e.message : e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
