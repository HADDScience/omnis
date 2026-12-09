/**
 * 옴니스 코어 P9 · P10(장부) — 유형을 등록하며 건 트리거의 전후 쓰기 지연. 로컬 스냅숏 복제 DB 에서만 돈다(P4 의 measure-object-writes.ts 와 같은 방법).
 *
 *   DATABASE_URL=…/omnis_p9 N=300 npx tsx scripts/measure-type-writes.ts quote before
 *   (마이그레이션 적용) …                                                     quote after
 *
 * 유형마다 화면이 실제로 부르는 쓰기 함수를 쓴다. 고친 칸은 끝에 원래 값으로 돌린다. 쓰기마다 걸린 시간을 재 p50 · p95 를 낸다.
 */
import "dotenv/config"
import { prisma } from "@/lib/db"
import { createContact, createPayment, createStockMove, deletePayment, deleteStockMove, linkTaxInvoice, updateQuote, updateSampleRequest, updateShipment } from "@/lib/crm-ops"
import { setTurnAndDue } from "@/lib/ip-data"

const TYPE = process.argv[2] ?? ""
const LABEL = process.argv[3] ?? "run"
const N = Number(process.env.N ?? 100)
const WARM = 10

const url = process.env.DATABASE_URL ?? ""
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) throw new Error("로컬 DB 에서만 돈다 — 운영 · 데모를 가리키면 멈춘다")

const q = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}
async function timeIt(name: string, fn: (i: number) => Promise<unknown>) {
  for (let i = 0; i < WARM; i++) await fn(-1 - i)
  const ms: number[] = []
  for (let i = 0; i < N; i++) {
    const t = performance.now()
    await fn(i)
    ms.push(performance.now() - t)
  }
  return { name, n: N, p50: +q(ms, 0.5).toFixed(2), p95: +q(ms, 0.95).toFixed(2) }
}

const CASES: Record<string, () => Promise<{ name: string; n: number; p50: number; p95: number }[]>> = {
  async quote() {
    const user = await prisma.user.findFirstOrThrow({ select: { id: true, name: true } })
    const quote = await prisma.crmQuote.findFirstOrThrow({ orderBy: { createdAt: "asc" }, select: { id: true, note: true, orgId: true } })
    const out = [
      await timeIt("CrmQuote updateQuote(화면 PATCH — 비고)", async (i) => {
        const r = await updateQuote(quote.id, { note: `측정 ${LABEL} ${i}` }, user)
        if (!r.ok) throw new Error(JSON.stringify(r))
      }),
      await timeIt("CrmQuote create + delete(품목 없는 행)", async (i) => {
        const r = await prisma.crmQuote.create({ data: { code: `MEASURE-${LABEL}-${i}-${Date.now()}`, quotedAt: new Date(), orgId: quote.orgId } })
        await prisma.crmQuote.delete({ where: { id: r.id } })
      }),
    ]
    await prisma.crmQuote.update({ where: { id: quote.id }, data: { note: quote.note } })
    return out
  },
  async shipment() {
    const sh = await prisma.crmShipment.findFirstOrThrow({ orderBy: { createdAt: "asc" }, select: { id: true, note: true, orgId: true, productId: true } })
    const out = [
      await timeIt("CrmShipment updateShipment(화면 PATCH — 비고)", async (i) => {
        const r = await updateShipment(sh.id, { note: `측정 ${LABEL} ${i}` })
        if (!r.ok) throw new Error(JSON.stringify(r))
      }),
      await timeIt("CrmShipment create + delete(재고 이동 없는 행)", async (i) => {
        const r = await prisma.crmShipment.create({ data: { code: `MEASURE-${LABEL}-${i}-${Date.now()}`, shippedAt: new Date(), orgId: sh.orgId, productId: sh.productId } })
        await prisma.crmShipment.delete({ where: { id: r.id } })
      }),
    ]
    await prisma.crmShipment.update({ where: { id: sh.id }, data: { note: sh.note } })
    return out
  },
  async sample() {
    const sp = await prisma.crmSampleRequest.findFirstOrThrow({ orderBy: { createdAt: "asc" }, select: { id: true, note: true, orgId: true } })
    const out = [
      await timeIt("CrmSampleRequest updateSampleRequest(화면 PATCH — 비고)", async (i) => {
        const r = await updateSampleRequest(sp.id, { note: `측정 ${LABEL} ${i}` })
        if (!r.ok) throw new Error(JSON.stringify(r))
      }),
      await timeIt("CrmSampleRequest create + delete", async (i) => {
        const r = await prisma.crmSampleRequest.create({ data: { code: `MEASURE-${LABEL}-${i}-${Date.now()}`, requestedAt: new Date(), orgId: sp.orgId } })
        await prisma.crmSampleRequest.delete({ where: { id: r.id } })
      }),
    ]
    await prisma.crmSampleRequest.update({ where: { id: sp.id }, data: { note: sp.note } })
    return out
  },
  async contact() {
    // 연락처는 화면 · 도구 모두 만들기만 있다 — 만들기 경로(createContact) + 지우기, 그리고 칼럼 하나 고치기(원시)
    const ct = await prisma.crmContact.findFirstOrThrow({ orderBy: { code: "asc" }, select: { id: true, note: true, orgId: true } })
    const out = [
      await timeIt("CrmContact createContact(화면 POST) + delete", async (i) => {
        const r = await createContact({ orgId: ct.orgId, name: `측정 ${LABEL} ${i}` })
        if (!r.ok) throw new Error(JSON.stringify(r))
        await prisma.crmContact.delete({ where: { id: r.value.id } })
      }),
      await timeIt("CrmContact update(메모)", async (i) => {
        await prisma.crmContact.update({ where: { id: ct.id }, data: { note: `측정 ${LABEL} ${i}` } })
      }),
    ]
    await prisma.crmContact.update({ where: { id: ct.id }, data: { note: ct.note } })
    return out
  },
  // ─── P10 장부 ───
  async stock_move() {
    // 화면 「재고 › 입고」 와 같은 함수(createStockMove) + 지우기(deleteStockMove). 젤이 아닌 제품 하나로
    const product = await prisma.crmProduct.findFirstOrThrow({ where: { gelType: null }, orderBy: { code: "asc" }, select: { id: true } })
    return [
      await timeIt("CrmStockMove createStockMove(화면 POST) + deleteStockMove", async (i) => {
        const r = await createStockMove({ movedAt: new Date(), productId: product.id, direction: "IN", quantity: 1, note: `측정 ${LABEL} ${i}` })
        if (!r.ok) throw new Error(JSON.stringify(r))
        const d = await deleteStockMove(r.value.id)
        if (!d.ok) throw new Error(JSON.stringify(d))
      }),
    ]
  },
  async payment() {
    // 화면 「입금」 과 같은 함수(createPayment · deletePayment). 남은 금액이 있는 매출 세금계산서에 1원씩
    const user = await prisma.user.findFirstOrThrow({ select: { id: true } })
    const inv = await prisma.taxInvoice.findFirstOrThrow({ where: { direction: "SALE", payments: { none: {} }, originalApprovalNo: null }, orderBy: { issuedOn: "desc" }, select: { id: true } })
    return [
      await timeIt("CrmPayment createPayment(화면 POST) + deletePayment", async (i) => {
        const r = await createPayment({ invoiceId: inv.id, paidOn: "2026-12-09", amountKrw: 1, note: `측정 ${LABEL} ${i}` }, user.id)
        if (!r.ok) throw new Error(JSON.stringify(r))
        const d = await deletePayment(r.value.id, user.id)
        if (!d.ok) throw new Error(JSON.stringify(d))
      }),
    ]
  },
  async tax_invoice() {
    // 화면 견적 상세의 「세금계산서 잇기 · 끊기」 와 같은 함수(linkTaxInvoice). 끝에 원래 연결 · 견적 발행일로 돌린다
    const user = await prisma.user.findFirstOrThrow({ select: { id: true } })
    const inv = await prisma.taxInvoice.findFirstOrThrow({ where: { direction: "SALE" }, orderBy: { issuedOn: "desc" }, select: { id: true, quoteId: true } })
    const quote = await prisma.crmQuote.findFirstOrThrow({ orderBy: { createdAt: "asc" }, select: { id: true, taxInvoicedAt: true } })
    const out = [
      await timeIt("TaxInvoice linkTaxInvoice(화면 PATCH — 잇기 · 끊기 번갈아)", async (i) => {
        const r = await linkTaxInvoice(inv.id, i % 2 ? null : quote.id, user.id)
        if (!r.ok) throw new Error(JSON.stringify(r))
      }),
    ]
    await prisma.taxInvoice.update({ where: { id: inv.id }, data: { quoteId: inv.quoteId } })
    await prisma.crmQuote.update({ where: { id: quote.id }, data: { taxInvoicedAt: quote.taxInvoicedAt } })
    await prisma.activityLog.deleteMany({ where: { action: "crm.invoice.linked", entityId: inv.id, createdAt: { gt: new Date(Date.now() - 30 * 60_000) } } })
    return out
  },
  async ip_progress() {
    // 화면 「차례 · 기한」 과 같은 함수(setTurnAndDue). 끝에 원래 값으로 돌린다
    const user = await prisma.user.findFirstOrThrow({ select: { id: true } })
    const [row] = await prisma.$queryRaw<{ id: string; next_turn: "us" | "firm" | "none"; due_on: string | null }[]>`
      SELECT id::text AS id, next_turn, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM ip.progress_entries ORDER BY occurred_on DESC LIMIT 1`
    const out = [
      await timeIt("ip.progress_entries setTurnAndDue(화면 PATCH — 차례 번갈아)", async (i) => {
        await setTurnAndDue(user.id, row.id, i % 2 ? "us" : "firm", row.due_on)
      }),
    ]
    await setTurnAndDue(user.id, row.id, row.next_turn, row.due_on)
    return out
  },
}

async function main() {
  const run = CASES[TYPE]
  if (!run) throw new Error(`유형: ${Object.keys(CASES).join(" · ")}`)
  const db = (await prisma.$queryRawUnsafe<{ d: string; trg: number }[]>(
    `select current_database() d, (select count(*)::int from pg_trigger where tgname = 'omnis_capture_change') trg`
  ))[0]
  const out = await run()
  console.log(JSON.stringify({ db: db.d, triggers: db.trg, type: TYPE, label: LABEL, out }, null, 1))
  // 측정으로 생긴 outbox 줄은 지운다(소비기가 측정 값을 이력으로 옮기지 않게)
  await prisma.$executeRawUnsafe(`delete from "ObjectChange" where "processedAt" is null and "createdAt" > now() - interval '30 minutes'`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
