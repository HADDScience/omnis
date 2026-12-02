// 시험 계정 「옴니스 시험」 만들기 · MCP 토큰 발급 — lib/test-accounts.ts
//
//   pnpm tsx scripts/create-test-account.ts                    건식: 무엇을 할지만 찍는다(쓰지 않는다)
//   pnpm tsx scripts/create-test-account.ts --apply            계정을 만든다(이미 있으면 표시만 맞춘다)
//   pnpm tsx scripts/create-test-account.ts --apply --issue-token
//                                                              + MCP 토큰을 (다시) 발급해 macOS 키체인에만 넣는다
//   운영(neon.tech)에 쓰려면 --prod 를 함께 준다. 운영은 PR 머지 뒤, 작업지시자 승인 뒤에만.
//
// 토큰 원문은 화면 · 로그 · 파일에 남기지 않는다. 키체인(서비스 omnis-test-mcp, 계정 = 이 DB 호스트)에만 넣는다.
// 읽기: security find-generic-password -s omnis-test-mcp -a <호스트> -w (scripts/measure-ask.ts 가 읽는다)
// 비밀번호는 bcrypt 형식이 아닌 값이라 어떤 비밀번호와도 맞지 않고, 로그인 경로는 isTestAccount 로도 막힌다.
import { execFileSync } from "node:child_process"
import { prisma } from "../lib/db"
import { reissueMcpToken, currentMcpToken } from "../lib/ip-mcp"

export const TEST_ACCOUNT_NAME = "옴니스 시험"
export const KEYCHAIN_SERVICE = "omnis-test-mcp"

const has = (f: string) => process.argv.includes(f)

function dbHost(): string {
  const url = process.env.DATABASE_URL ?? ""
  try {
    const u = new URL(url)
    return `${u.hostname}${u.pathname}`
  } catch {
    return "(알 수 없음)"
  }
}

async function main() {
  const apply = has("--apply")
  const issue = has("--issue-token")
  const host = dbHost()
  const prod = /neon\.tech/.test(host)
  if (prod && apply && !has("--prod")) throw new Error(`운영 DB(${host})다 — 쓰려면 --prod 를 함께 준다(승인 뒤에만)`)
  if (issue && !apply) throw new Error("--issue-token 은 --apply 와 함께 준다")
  if (issue && process.platform !== "darwin") throw new Error("토큰은 macOS 키체인에만 넣는다 — macOS 에서 돌린다")

  console.log(`DB ${host}${prod ? " (운영)" : ""} · ${apply ? "실행" : "건식"}${issue ? " · 토큰 발급" : ""}`)
  // 마이그레이션(20261202180000_user_test_account) 전이면 칼럼이 없다 — 건식은 그래도 무엇을 할지 보여 주고, 실행은 막는다
  const [{ exists: hasColumn }] = await prisma.$queryRaw<{ exists: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'User' AND column_name = 'isTestAccount') AS exists`
  if (!hasColumn) console.log("User.isTestAccount 칼럼이 아직 없다 — 마이그레이션(migrate deploy) 전이다")
  if (!hasColumn && apply) throw new Error("마이그레이션 20261202180000_user_test_account 를 먼저 적용한다")
  const row = await prisma.user.findUnique({ where: { name: TEST_ACCOUNT_NAME }, select: { id: true, isActive: true, role: true } })
  const found = row
    ? { ...row, isTestAccount: hasColumn ? (await prisma.user.findUniqueOrThrow({ where: { id: row.id }, select: { isTestAccount: true } })).isTestAccount : false }
    : null
  const plan = found
    ? found.isTestAccount && found.isActive && found.role === "MEMBER"
      ? "이미 있음 — 바꿀 것 없음"
      : `이미 있음 — 표시를 맞춘다(isTestAccount ${found.isTestAccount} → true · isActive ${found.isActive} → true · role ${found.role} → MEMBER)`
    : "새로 만든다(구성원 · 시험 계정 · 비밀번호 로그인 불가)"
  console.log(`계정 「${TEST_ACCOUNT_NAME}」: ${plan}`)
  if (found) {
    const tok = await currentMcpToken(found.id)
    // 토큰은 앞자리도 찍지 않는다 — 있는지 · 언제 만들었는지만
    console.log(`MCP 토큰: ${tok ? `있음(발급 ${tok.createdAt.slice(0, 10)} · 마지막 사용 ${tok.lastUsedAt?.slice(0, 16) ?? "없음"})` : "없음"}`)
  }
  if (!apply) {
    console.log("건식 — 쓰지 않았다. --apply 로 실행한다")
    return
  }

  const ok = !!found && found.isTestAccount && found.isActive && found.role === "MEMBER"
  const user = ok
    ? { id: found!.id }
    : found
    ? await prisma.user.update({ where: { id: found.id }, data: { isTestAccount: true, isActive: true, role: "MEMBER" }, select: { id: true } })
    : await prisma.user.create({
        data: {
          name: TEST_ACCOUNT_NAME,
          // bcrypt 형식이 아니라 어떤 비밀번호와도 맞지 않는다(lib/system-user.ts 와 같은 방법)
          passwordHash: "!test-account",
          role: "MEMBER",
          isActive: true,
          isTestAccount: true,
          position: "시험",
          // 온보딩 · 새 판 안내를 띄우지 않는다(화면에 들어오지 않는 계정)
          onboardingCompletedAt: new Date(),
          onboardingVideoSeenAt: new Date(),
        },
        select: { id: true },
      })
  console.log(`계정 ${ok ? "그대로 둔다" : found ? "표시를 맞췄다" : "만들었다"} — id ${user.id}`)

  if (issue) {
    const raw = await reissueMcpToken(user.id)
    // 키체인에만 — 같은 이름이 있으면 바꾼다(-U). 원문은 찍지 않는다
    execFileSync("security", ["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", host, "-l", `옴니스 시험 MCP (${host})`, "-w", raw], { stdio: "ignore" })
    console.log(`토큰 발급 — 키체인 서비스 ${KEYCHAIN_SERVICE} · 계정 ${host} 에 넣었다. 전에 쓰던 토큰은 폐기됐다`)
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
