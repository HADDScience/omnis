/**
 * e2e 전용 가짜 Vercel Global Config. 메모리에 항목을 두고 두 길을 흉내 낸다.
 *   읽기(@vercel/global-config SDK, 바깥 주소 연결):  GET /ecfg_e2e/items?version=1&key=… · /ecfg_e2e/item/:key · /ecfg_e2e/digest
 *   쓰기(lib/flags.ts 의 REST):                     GET /v1/global-config/ecfg_e2e/item/:key · PATCH /v1/global-config/ecfg_e2e/items
 *   시험 전용:                                       POST /__reset — 처음 값으로
 * 실행: node scripts/e2e-fake-global-config.mjs  (포트 E2E_FAKE_GC_PORT, 기본 5807)
 * 서버 env: GLOBAL_CONFIG=http://127.0.0.1:5807/ecfg_e2e?token=e2e · FLAGS_VERCEL_API=http://127.0.0.1:5807 · VERCEL_FLAGS_TOKEN=e2e
 */
import { createServer } from "node:http"

const port = Number(process.env.E2E_FAKE_GC_PORT ?? 5807)
const ID = "ecfg_e2e"
const TOKEN = "e2e"
const initial = () =>
  new Map([
    ["maintenance", { mode: "off", message: "", updatedAt: null }],
    ["flags", { OMNIS_PROACTIVE: null, OMNIS_TODAY: null, OMNIS_CLASSIFY: null, OMNIS_CLASSIFY_SOURCES: null, OMNIS_COLLECT: null, OMNIS_COLLECT_RELATE: null, CARD_AUTO_APPLY: null }],
    ["flag_people", { "proactive.users": null, "today.users": null, "ai_survey.users": null }],
  ])
let items = initial()
let version = 0

const json = (res, status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body))

createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1")
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", () => {
    if (req.method === "POST" && url.pathname === "/__reset") {
      items = initial()
      version++
      return json(res, 200, { ok: true })
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(res, 401, { error: "unauthorized" })
    let m
    if (req.method === "GET" && url.pathname === `/${ID}/items`) {
      const keys = url.searchParams.getAll("key")
      const out = {}
      for (const [k, v] of items) if (!keys.length || keys.includes(k)) out[k] = v
      return json(res, 200, out)
    }
    if (req.method === "GET" && url.pathname === `/${ID}/digest`) return json(res, 200, `d${version}`)
    if (req.method === "GET" && (m = url.pathname.match(new RegExp(`^/${ID}/item/([\\w-]+)$`)))) {
      return items.has(m[1]) ? json(res, 200, items.get(m[1])) : json(res, 404, { error: "not found" })
    }
    if (req.method === "GET" && (m = url.pathname.match(new RegExp(`^/v1/global-config/${ID}/item/([\\w-]+)$`)))) {
      return items.has(m[1]) ? json(res, 200, { key: m[1], value: items.get(m[1]) }) : json(res, 404, { error: "not found" })
    }
    if (req.method === "PATCH" && url.pathname === `/v1/global-config/${ID}/items`) {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
      for (const it of body.items ?? []) {
        if (it.operation === "delete") items.delete(it.key)
        else items.set(it.key, it.value)
      }
      version++
      return json(res, 200, { status: "ok" })
    }
    json(res, 404, { error: "not found" })
  })
}).listen(port, "127.0.0.1", () => console.log(`fake global config :${port}`))
