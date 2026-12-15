// 분류 파이프라인 미디어 처리(B) 확인 — 로컬 DB · 로컬 저장소(_dev)에서만. 실행: npx tsx scripts/verify-collect-media.ts [--model]
// 첨부 다섯 개(사진 · PDF · 워드 · 텍스트 · zip)를 단 글을 만들어 off → dry → on → 다시 on 을 돌리고, 끝나면 지운다.
// --model 이면 사진 한 장을 실제 사진 모델(lib/ai-models.ts photo)로 설명한다(로컬 DB 의 AiUsage 에 한 줄). 없으면 가짜 설명.
import "dotenv/config"
import assert from "node:assert/strict"
import JSZip from "jszip"
import sharp from "sharp"

const url = new URL(process.env.DATABASE_URL!)
if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("로컬 DB만 허용")
const useModel = process.argv.includes("--model")

const { prisma } = await import("../lib/db")
const { putObject, deleteObject, objectKeyFor } = await import("../lib/storage")
const { describeMediaRun } = await import("../lib/objects/collect/media")

/** 글자 한 줄이 든 최소 PDF — xref 위치를 계산해 만든다 */
function tinyPdf(text: string): Buffer {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    (() => { const s = `BT /F1 12 Tf 10 50 Td (${text}) Tj ET`; return `<< /Length ${s.length} >>\nstream\n${s}\nendstream` })(),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let out = "%PDF-1.4\n"
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, "latin1")
}

async function tinyDocx(text: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="120" font-size="44" font-family="sans-serif">MEDIA CHECK 2026</text><text x="40" y="200" font-size="28" font-family="sans-serif">Quote No. Q-1215</text></svg>`
const samples: { name: string; mime: string; body: Buffer }[] = [
  { name: "check.jpg", mime: "image/jpeg", body: await sharp(Buffer.from(svg)).jpeg().toBuffer() },
  { name: "check.pdf", mime: "application/pdf", body: tinyPdf("Media pipeline PDF body") },
  { name: "check.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", body: await tinyDocx("워드 본문 확인") },
  { name: "check.txt", mime: "text/plain", body: Buffer.from("텍스트 본문 확인\n둘째 줄") },
  { name: "check.zip", mime: "application/zip", body: Buffer.from("PK") },
]

const user = await prisma.user.findFirstOrThrow({ where: { isActive: true }, select: { id: true } })
const room = await prisma.chatRoom.create({ data: { name: "미디어 처리 검증", kind: "COMPANY", createdById: user.id } })
const msg = await prisma.chatMessage.create({ data: { roomId: room.id, authorId: user.id, content: "견적서랑 사진 올립니다" } })
const files: { id: string; name: string }[] = []
let photoCalls = 0
const fakeDescribe = async () => {
  photoCalls++
  return { text: JSON.stringify({ 종류: "문서", 설명: "흰 바탕에 글자", 사진속글자: "MEDIA CHECK 2026", 업무: "", 검색어: ["검증"] }), describedBy: "fake", costKrw: 0 }
}
const describe = useModel ? undefined : fakeDescribe
const show = (label: string, r: Awaited<ReturnType<typeof describeMediaRun>>) =>
  console.log(label, JSON.stringify(r.trace.map((t) => ({ kind: t.kind, step: t.step, why: t.why, chars: t.chars, costKrw: t.costKrw, ms: t.ms }))))

try {
  for (const s of samples) {
    const f = await prisma.file.create({ data: { name: s.name, path: "", size: s.body.length, mimeType: s.mime, messageId: msg.id } })
    await prisma.file.update({ where: { id: f.id }, data: { path: objectKeyFor(f.id, s.name) } })
    await putObject(objectKeyFor(f.id, s.name), s.body, s.mime)
    files.push(f)
  }
  const cacheCols = async () => prisma.file.findMany({ where: { messageId: msg.id }, select: { describedAt: true, extractedAt: true } })

  const off = await describeMediaRun(msg.id, { mode: "off", describe: fakeDescribe })
  show("off", off)
  assert.equal(off.parts.length, 0)
  assert.equal(photoCalls, 0)

  const dry = await describeMediaRun(msg.id, { mode: "dry", describe })
  show("dry", dry)
  assert.deepEqual(dry.parts.map((p) => p.kind).sort(), ["docx", "image", "pdf", "text"])
  assert.ok(dry.parts.find((p) => p.kind === "pdf")!.text.includes("Media pipeline PDF body"))
  assert.ok(dry.parts.find((p) => p.kind === "docx")!.text.includes("워드 본문 확인"))
  assert.ok((await cacheCols()).every((c) => !c.describedAt && !c.extractedAt), "dry 는 첨부에 쓰지 않는다")

  const on = await describeMediaRun(msg.id, { mode: "on", describe })
  show("on", on)
  assert.ok(on.parts.every((p) => !p.cached))
  const after = await prisma.file.findMany({ where: { messageId: msg.id }, select: { name: true, describedAt: true, extractedAt: true, extractedBy: true } })
  assert.ok(after.find((f) => f.name === "check.jpg")!.describedAt)
  for (const n of ["check.pdf", "check.docx", "check.txt"]) assert.ok(after.find((f) => f.name === n)!.extractedAt, n)
  assert.equal(after.find((f) => f.name === "check.zip")!.extractedAt, null, "모르는 형식은 캐시하지 않는다(다시 봐도 모델 · 파일을 열지 않는다)")

  const before = photoCalls
  const again = await describeMediaRun(msg.id, { mode: "on", describe: fakeDescribe, extract: async () => { throw new Error("다시 열면 안 된다") } })
  show("again", again)
  assert.equal(photoCalls, before, "캐시된 사진은 다시 설명하지 않는다")
  assert.equal(again.parts.length, 4)
  assert.ok(again.parts.every((p) => p.cached))
  if (useModel) console.log("사진 설명(모델):", on.parts.find((p) => p.kind === "image")!.text.split("\n")[0])
  console.log("통과")
} finally {
  for (const f of files) await deleteObject(objectKeyFor(f.id, f.name)).catch(() => {})
  await prisma.file.deleteMany({ where: { messageId: msg.id } })
  await prisma.chatMessage.deleteMany({ where: { id: msg.id } })
  await prisma.chatRoom.delete({ where: { id: room.id } })
  await prisma.$disconnect()
}
