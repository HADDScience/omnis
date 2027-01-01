// 업무 상태를 쓰는 코드는 완료 시각도 같이 정해야 한다 — 새 길이 completionPatch 를 빠뜨리면 이 시험이 실패한다
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const DIRS = ["app", "lib", "components", "import-tools"]

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield p
  }
}

/** task.update / updateMany / create 호출 하나의 인자(괄호 짝을 맞춰 자른다) */
function calls(src: string): string[] {
  const out: string[] = []
  const re = /\.task\.(update|updateMany|create)\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    let depth = 1
    let i = m.index + m[0].length
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === "(") depth++
      else if (src[i] === ")") depth--
    }
    out.push(src.slice(m.index, i))
  }
  return out
}

/**
 * 상태를 쓰는 호출인가. 변수로 넘긴 data(data · updateData · 줄여 쓴 `data,`)도 상태를 담을 수 있어 센다.
 * 새로 만들면서 완료가 아닌 상태를 글자 그대로 넣는 것은 뺀다 — 완료 시각 기본값(null)이 맞다.
 */
const writesStatus = (call: string) => {
  if (/^\.task\.create\(/.test(call) && /status:\s*"(TODO|IN_PROGRESS|REVIEW)"/.test(call)) return false
  return /\bstatus\b/.test(call) || /data:\s*(data|updateData)\b/.test(call) || /[{,]\s*data\s*[,}]/.test(call)
}

test("업무 상태를 쓰는 파일은 completionPatch(또는 그것을 품은 statusPatch · completedAt)를 함께 쓴다", () => {
  const missing: string[] = []
  for (const dir of DIRS) {
    for (const f of files(join(ROOT, dir))) {
      const src = readFileSync(f, "utf8")
      if (!calls(src).some(writesStatus)) continue
      if (!/completionPatch|statusPatch|completedAt/.test(src)) missing.push(relative(ROOT, f))
    }
  }
  assert.deepEqual(missing, [])
})

test("시험의 자기 점검 — 상태를 쓰는 호출을 알아본다", () => {
  assert.equal(calls('await prisma.task.update({ where: { id }, data: { status: "TODO" } })').some(writesStatus), true)
  assert.equal(calls("await tx.task.update({ where: { id }, data: { parentTaskId: p } })").some(writesStatus), false)
  assert.equal(calls("await prisma.task.update({ where: { id: task.id }, data: updateData })").some(writesStatus), true)
  assert.equal(calls("await prisma.task.update({\n    where: { id: taskId },\n    data,\n    include: X,\n  })").some(writesStatus), true)
  assert.equal(calls('await tx.task.create({ data: { name, status: "TODO" } })').some(writesStatus), false)
  assert.equal(calls("await prisma.task.create({ data: { name, status } })").some(writesStatus), true)
})
