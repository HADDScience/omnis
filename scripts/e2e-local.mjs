/** Isolate destructive demo seeding from the developer's database and running app. */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import dotenv from "dotenv"
import { request } from "@playwright/test"
import { PrismaClient } from "../generated/prisma/index.js"

const root = process.cwd()
const local = { ...dotenv.parse(fs.readFileSync(".env")), ...process.env }
const target = new URL(local.DATABASE_URL)
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(target.hostname))
  throw new Error(
    "E2E requires a local PostgreSQL host; remote databases are rejected."
  )
const database = `omnis_e2e_${randomUUID().replaceAll("-", "")}`
const adminUrl = new URL(target)
adminUrl.pathname = "/postgres"
const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() })
target.pathname = `/${database}`
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "omnis-e2e-"))
const port = 3002
const env = {
  ...local,
  E2E_ISOLATED: "true",
  E2E_PASSWORD: "demo1234",
  DATABASE_URL: target.toString(),
  POSTGRES_URL_NON_POOLING: target.toString(),
  NEXT_PUBLIC_BASE_PATH: "",
  PUBLIC_URL: `http://localhost:${port}`,
  NEXTAUTH_URL: `http://localhost:${port}`,
  AUTH_URL: `http://localhost:${port}`,
  NEXT_PUBLIC_IS_DEMO: "true",
  // 가짜 NAS 와 함께 입력창 첨부를 연다(lib/demo.ts E2E_ATTACH) — CI 와 같다
  NEXT_PUBLIC_E2E_ATTACH: "1",
  NEXT_PUBLIC_UI_METRICS: "1",
  // 옴니스 실행은 시험 모델로 — 벤더를 부르지 않는다(lib/agent/fake-model.ts, CI 와 같다)
  OMNIS_AGENT_FAKE: "1",
  // 승인 서명 — 없으면 에이전트 라우트가 503 이다. 로컬 .env 에 없으면 시험 자리값(CI 와 같은 길이 조건)
  OMNIS_AGENT_APPROVAL_SECRET: local.OMNIS_AGENT_APPROVAL_SECRET ?? "e2e-only-agent-approval-secret-not-real",
  // AI 활용 설문은 허용한 계정에만 열린다 — 시험은 전원에게 열고 돈다(CI 와 같다)
  AI_SURVEY_ALLOW_USER_IDS: "*",
  // 설문 화면 입구 — 운영은 숨김(기본 off), 시험은 켜고 돈다(CI 와 같다)
  AI_SURVEY_ENTRY: "on",
  // 옴니스 코어 C3 채팅 점 · 카드 — 화면만 켠다(글마다 처리 OMNIS_COLLECT 는 끈 채, CI 와 같다)
  OMNIS_COLLECT_MARKS: "on",
  // 웍스 캘린더 이름만 — 접속 정보는 비워 동기화가 돌지 않는다(CI 와 같다, tests/feature/intern-role.spec.ts)
  CALDAV_CALENDARS: "E2E 회사 일정",
  CALDAV_HOME_URL: "",
  CALDAV_USERNAME: "",
  CALDAV_PASSWORD: "",
  // 채용 지원서 입구 — CI 와 같은 시험 자리값(tests/feature/hr-applications.spec.ts)
  WEBSITE_CAREER_SECRET: "ci-only-career-secret",
  WEBSITE_CAREER_UPLOAD_KEY: "ci-only-career-upload-key",
  // 옴니스가 먼저 묻기 — CI 와 같다. 받는 사람이 없으면 아무 일도 없다(tests/feature/omnis-proactive.spec.ts)
  OMNIS_PROACTIVE: "on",
  // 오늘 할 일 시트 — CI 와 같다. 받는 사람(today.users)이 없으면 아무 일도 없다. 모델 단계는 끈다(tests/feature/today-sheet-api.spec.ts)
  OMNIS_TODAY: "on",
  OMNIS_TODAY_MODEL: "off",
  CRON_SECRET: "ci-only-cron-secret",
  // 메일 탭 — 목 메일 서버(lib/mail/mock.ts). 실제 웍스에 접속 · 발송하지 않는다(CI 와 같다)
  MAIL_TRANSPORT: "mock",
  // 메일 탭 대상 — 시험 계정 이름. 사원2 는 빠진다(CI 와 같다)
  MAIL_ALLOW_USER_IDS: "팀장,부팀장,사원1",
  MAIL_CREDENTIAL_KEY: "Y2ktb25seS1tYWlsLWNyZWRlbnRpYWwta2V5LTMyYnk=",
  // 기능 스위치 · 점검 스위치의 Global Config — 가짜 서버(scripts/e2e-fake-global-config.mjs, CI 와 같다). 실제 스토어를 부르지 않는다
  GLOBAL_CONFIG: "http://127.0.0.1:5807/ecfg_e2e?token=e2e",
  FLAGS_VERCEL_API: "http://127.0.0.1:5807",
  VERCEL_FLAGS_TOKEN: "e2e",
  BASE_URL: `http://localhost:${port}`,
}
let server
let fakeGc
let created = false
let db
const run = (command, args) =>
  execFileSync(command, args, { cwd: workspace, env, stdio: "inherit" })
console.log(`E2E target: ${target.hostname}:${target.port}/${database}`)
console.log(`E2E workspace/logs: ${workspace}`)
try {
  // Fail before creating resources if another service owns the fixed test port.
  const net = await import("node:net")
  const probe = net.createServer()
  probe.listen(port)
  await once(probe, "listening")
  await new Promise((resolve) => probe.close(resolve))
  // 커밋하지 않은 새 파일도 함께 옮긴다 — push 전 게이트(test:e2e:affected)는 작업 중인 트리를 돌려야 한다.
  // 추적된 파일만 옮기면 새로 만든 테스트 도우미가 빠져 "Cannot find module" 로 깨졌다(2026-10-29)
  for (const file of execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue
    const destination = path.join(workspace, file)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(file, destination)
  }
  fs.symlinkSync(
    path.join(root, "node_modules"),
    path.join(workspace, "node_modules"),
    "dir"
  )
  fs.symlinkSync(
    path.join(root, "generated"),
    path.join(workspace, "generated"),
    "dir"
  )
  await admin.$executeRawUnsafe(`CREATE DATABASE "${database}"`)
  created = true
  run("npx", ["prisma", "migrate", "deploy"])
  run("npx", ["tsx", "prisma/demo-seed.ts"])
  // 옴니스 코어 유형 정의 — AI 제안(Proposal)이 유형 행을 외래키로 가리킨다(P7)
  run("npx", ["tsx", "scripts/objects-sync.ts", "--apply"])
  db = new PrismaClient({ datasourceUrl: target.toString() })
  await db.user.updateMany({
    data: {
      onboardingVideoSeenAt: new Date(),
      onboardingCompletedAt: new Date(),
      // 지금 안내 판까지 본 것으로 — 판을 올려도 시험 계정에 안내가 덮이지 않게(lib/onboarding-version.ts)
      onboardingVersion: Number(/ONBOARDING_VERSION = (\d+)/.exec(fs.readFileSync(path.join(root, "lib/onboarding-version.ts"), "utf8"))[1]),
    },
  })
  const log = fs.openSync(path.join(workspace, "server.log"), "a")
  fakeGc = spawn("node", [path.join(root, "scripts/e2e-fake-global-config.mjs")], { cwd: workspace, env, stdio: ["ignore", log, log] })
  server = spawn("npm", ["run", "dev", "--", "--port", String(port)], {
    cwd: workspace,
    env,
    detached: true,
    stdio: ["ignore", log, log],
  })
  fs.closeSync(log)
  let ready = false
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null)
      throw new Error("E2E server exited; inspect server.log")
    try {
      if (
        (
          await fetch(`${env.BASE_URL}/login`, {
            signal: AbortSignal.timeout(2000),
          })
        ).ok
      ) {
        ready = true
        break
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  if (!ready) throw new Error("E2E server did not become ready")
  // Compile the authenticated routes before browser timeouts measure user interaction.
  const client = await request.newContext({
    baseURL: env.BASE_URL,
    timeout: 120_000,
  })
  try {
    const { csrfToken } = await (await client.get("/api/auth/csrf")).json()
    await client.post("/api/auth/callback/credentials", {
      form: {
        csrfToken,
        name: "팀장",
        password: "demo1234",
        callbackUrl: env.BASE_URL + "/tasks",
      },
    })
    const task = await db.task.findFirstOrThrow()
    for (const route of [
      "/tasks",
      `/tasks/${task.id}`,
      "/omnis",
      "/reports",
    ]) {
      const response = await client.get(route)
      if (!response.ok() || response.url().includes("/login"))
        throw new Error(`Warmup failed: ${route} (${response.status()})`)
    }
    console.log("Authenticated routes warmed successfully")
  } finally {
    await client.dispose()
  }
  // pnpm run test:e2e:local -- <파일> 은 "--" 를 그대로 넘긴다. 그대로 두면 playwright 가 그 뒤 파일 지정을 무시하고 전체를 돌렸다
  run("npm", ["run", "test:e2e", "--", "--retries=0", ...process.argv.slice(2).filter((a) => a !== "--")])
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  fakeGc?.kill()
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM")
    } catch {}
    if (server.exitCode === null) await once(server, "exit")
  }
  await db?.$disconnect()
  if (created)
    await admin.$executeRawUnsafe(`DROP DATABASE "${database}" WITH (FORCE)`)
  await admin.$disconnect()
  console.log("Temporary E2E database removed; logs retained:", workspace)
}
