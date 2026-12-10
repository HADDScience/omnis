/**
 * 초대 링크 — 계정을 비활성으로 미리 만들고, 한 번만 쓰는 링크를 낸다. 설계: omnis-reports/intern-role-design-261209.md §2-6
 *
 *   pnpm run invite:create -- --name <이름> --role intern|member [--until YYYY-MM-DD] [--expires 7d]
 *                             [--email …] [--position …] [--department …] [--by <이름>] [--apply]
 *   pnpm run invite:reissue -- --name <이름> [--expires 7d] [--by <이름>] [--apply]
 *   pnpm run invite:list
 *
 * - 인턴은 --until(마지막 날, 서울)이 꼭 있어야 한다. 그다음 날 0시부터 로그인 · 기존 세션 · MCP 가 막힌다(기록은 남는다)
 * - 링크는 --apply 로 만들 때 **한 번만** 화면에 낸다. DB 에는 sha256 만 남아 다시 볼 수 없다
 * - 링크를 연 사람이 비밀번호를 정하면 계정이 켜지고 링크는 소모된다(app/invite/[token] · lib/invite.ts)
 * - 아직 받지 않은 초대는 reissue 로 링크만 새로 낸다(옛 링크는 그 자리에서 죽는다). 계정 · 역할 · 마지막 날은 그대로
 * - 직원과 인턴이 같은 흐름이다(역할만 다르다). 인턴 → 직원은 scripts/intern.ts promote
 * - 기본은 건식. 운영(Neon)에 쓰려면 --prod 를 함께 준다(작업지시자 승인 뒤)
 */
import "dotenv/config"
import { prisma } from "@/lib/db"
import { inviteSpec, lastDayOf, parseArgv, parseDuration, seoulTime } from "@/lib/intern-cli"
import { DEFAULT_PUBLIC_URL, inviteState, inviteUrl, newInviteToken, unusableHash } from "@/lib/invite"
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

/** 링크에 쓸 앱 주소 — PUBLIC_URL, 없으면 운영 주소. 로컬 .env 의 localhost 를 원격 DB 초대에 쓰지 않는다 */
function linkBase(remote: boolean): string {
  const env = process.env.PUBLIC_URL
  if (!env || (remote && /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(env))) return DEFAULT_PUBLIC_URL
  return env
}

async function create(remote: boolean) {
  const spec = inviteSpec(flags)
  if (!spec.ok) return stop(spec.error)
  const s = spec.value
  if (await prisma.user.findUnique({ where: { name: s.name }, select: { id: true } })) return stop(`이미 있는 이름: ${s.name} — 이름은 겹칠 수 없다`)
  let by: { id: string; name: string } | null = null
  if (s.by) {
    const u = await prisma.user.findUnique({ where: { name: s.by }, select: { id: true, name: true, role: true, isActive: true } })
    if (!u || !u.isActive || u.role === "INTERN") return stop(`--by ${s.by}: 재직 중인 직원 계정이 아니다`)
    by = { id: u.id, name: u.name }
  }
  const base = linkBase(remote)

  console.log(
    [
      `만들 것: ${s.name} — ${s.role}`,
      `  마지막 날 ${s.accessUntil ? lastDayOf(s.accessUntil) : "없음"} · 링크 ${seoulTime(s.expiresAt)} 까지`,
      `  메일 ${s.email ?? "-"} · 직급 ${s.position ?? "-"} · 부서 ${s.department ?? "-"}${by ? ` · 만든 사람 ${by.name}` : ""}`,
      `  링크 주소 ${base}/invite/…`,
    ].join("\n"),
  )
  if (!APPLY) return console.log("건식 — --apply 를 주면 계정과 링크를 만든다")

  const { token, tokenHash } = newInviteToken()
  await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: s.name,
        email: s.email,
        position: s.position,
        department: s.department,
        role: s.role,
        accessUntil: s.accessUntil,
        passwordHash: unusableHash(),
        isActive: false,
      },
      select: { id: true },
    })
    await tx.inviteLink.create({ data: { tokenHash, userId: user.id, expiresAt: s.expiresAt, createdBy: by?.id ?? null } })
    await tx.activityLog.create({
      data: {
        userId: by?.id ?? null,
        entity: ADMIN_AUDIT_ENTITY,
        entityId: user.id,
        action: "invite.create",
        title: `초대 — ${s.name} (${s.role})`,
        metadata: { role: s.role, accessUntil: s.accessUntil?.toISOString() ?? null, expiresAt: s.expiresAt.toISOString() },
      },
    })
  })
  console.log(`\n만들었다. 링크는 지금 한 번만 보인다 — 본인에게만 전하세요:\n\n  ${inviteUrl(token, base)}\n`)
}

/** 받지 않은 초대의 링크를 새로 낸다 — 만료됐거나 메일이 잘못 갔을 때. 받은 초대 · 끝난 계정은 손대지 않는다 */
async function reissue(remote: boolean) {
  const name = typeof flags.name === "string" ? flags.name.trim() : ""
  if (!name) return stop("--name 이 필요하다")
  const expiresRaw = typeof flags.expires === "string" ? flags.expires : "7d"
  const ms = parseDuration(expiresRaw)
  if (ms === null) return stop(`--expires 는 7d · 12h · 30m 꼴, 30일 이하: ${expiresRaw}`)
  const user = await prisma.user.findUnique({
    where: { name },
    select: { id: true, name: true, role: true, accessUntil: true, inviteLink: { select: { id: true, usedAt: true, expiresAt: true } } },
  })
  if (!user?.inviteLink) return stop(`초대가 없는 이름: ${name}`)
  if (user.inviteLink.usedAt) return stop(`${name} 은 이미 초대를 받았다(${seoulTime(user.inviteLink.usedAt)}) — 다시 낼 것이 없다`)
  if (user.accessUntil && user.accessUntil.getTime() <= Date.now()) return stop(`${name} 의 마지막 날이 지났다 — 새로 만들어야 한다`)
  let by: { id: string; name: string } | null = null
  if (typeof flags.by === "string") {
    const u = await prisma.user.findUnique({ where: { name: flags.by }, select: { id: true, name: true, role: true, isActive: true } })
    if (!u || !u.isActive || u.role === "INTERN") return stop(`--by ${flags.by}: 재직 중인 직원 계정이 아니다`)
    by = { id: u.id, name: u.name }
  }
  const expiresAt = new Date(Date.now() + ms)
  const base = linkBase(remote)
  console.log(`다시 낼 것: ${user.name} — ${user.role} · 옛 링크(${seoulTime(user.inviteLink.expiresAt)} 까지)는 죽는다 · 새 링크 ${seoulTime(expiresAt)} 까지`)
  if (!APPLY) return console.log("건식 — --apply 를 주면 링크를 새로 낸다")
  const { token, tokenHash } = newInviteToken()
  const linkId = user.inviteLink.id
  await prisma.$transaction(async (tx) => {
    // 받는 순간과 겹치면 바꾸지 않는다 — usedAt 이 비어 있을 때만
    const r = await tx.inviteLink.updateMany({ where: { id: linkId, usedAt: null }, data: { tokenHash, expiresAt, createdBy: by?.id ?? null } })
    if (r.count !== 1) throw new Stop(`${user.name} 이 방금 초대를 받았다 — 다시 내지 않았다`)
    await tx.activityLog.create({
      data: { userId: by?.id ?? null, entity: ADMIN_AUDIT_ENTITY, entityId: user.id, action: "invite.reissue", title: `초대 다시 냄 — ${user.name}`, metadata: { expiresAt: expiresAt.toISOString() } },
    })
  })
  console.log(`\n다시 냈다. 링크는 지금 한 번만 보인다 — 본인에게만 전하세요:\n\n  ${inviteUrl(token, base)}\n`)
}

async function list() {
  const rows = await prisma.inviteLink.findMany({
    orderBy: { createdAt: "desc" },
    select: { createdAt: true, expiresAt: true, usedAt: true, user: { select: { name: true, role: true, accessUntil: true } } },
  })
  if (!rows.length) return console.log("초대가 없다")
  const label = { ok: "대기", used: "받음", expired: "링크 만료", ended: "끝나는 날 지남", missing: "계정 없음" } as const
  const now = new Date()
  for (const r of rows) {
    const st = inviteState(r, now)
    const when = st === "used" && r.usedAt ? `받은 때 ${seoulTime(r.usedAt)}` : `링크 ${seoulTime(r.expiresAt)} 까지`
    console.log(`${r.user.name} — ${r.user.role} · ${label[st]} · ${when} · 마지막 날 ${r.user.accessUntil ? lastDayOf(r.user.accessUntil) : "없음"} · 만든 때 ${seoulTime(r.createdAt)}`)
  }
}

async function main() {
  if (errors.length) stop(errors.join("\n"))
  if (cmd !== "create" && cmd !== "reissue" && cmd !== "list") stop("명령은 create | reissue | list")
  const t = target()
  console.log(`대상 DB: ${t.host} / ${t.db}${t.prod ? " (운영)" : ""}${cmd !== "list" ? ` · ${APPLY ? "쓰기" : "건식"}` : ""}`)
  if (APPLY && t.prod && !PROD_OK) stop("운영(Neon)이다. 작업지시자 승인 뒤 --prod 를 함께 줘야 쓴다. 중단.")
  const remote = t.host !== "localhost" && t.host !== "127.0.0.1"
  if (cmd === "create") await create(remote)
  else if (cmd === "reissue") await reissue(remote)
  else await list()
}

runForTenant(DEFAULT_TENANT, main)
  .catch((e) => {
    console.error(e instanceof Stop ? e.message : e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
