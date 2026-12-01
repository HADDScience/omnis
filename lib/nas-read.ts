// NAS 파일 내용을 바로 읽는다(읽기 전용) — 첨부로 잇지 않는다(link_nas_file 은 쓰기라 확인 카드가 필요해 질문 경로에서 멈췄다).
// 텍스트 · PDF · 엑셀 · 워드(docx). 한글(hwp · hwpx)은 #297(rhwp) 이 들어오면 「hwp」 자리에서 그것을 부른다.
// 규칙(형식 · 자르기 · 비밀 가리기)은 lib/nas-read-text.ts
import * as XLSX from "xlsx"
import JSZip from "jszip"
import { extractText } from "unpdf"
import { readFile, statNasFile } from "@/lib/nas"
import { clipHeader, clipNasText, docxXmlToText, NAS_READ_MAX_BYTES, nasReadKind, type NasReadKind } from "@/lib/nas-read-text"

const KIND_LABEL: Record<NasReadKind, string> = {
  text: "텍스트", pdf: "PDF 본문", sheet: "엑셀(시트별 CSV)", docx: "워드 본문", hwp: "한글", image: "이미지", other: "파일",
}

async function readBuffer(path: string): Promise<Buffer | null> {
  const res = await readFile(path)
  if (!res) return null
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of res.body) {
    const b = Buffer.from(c)
    n += b.length
    // 정보(크기)가 틀려도 상한을 넘으면 끊는다
    if (n > NAS_READ_MAX_BYTES) { res.body.destroy(); return null }
    chunks.push(b)
  }
  return Buffer.concat(chunks)
}

async function extract(kind: NasReadKind, buf: Buffer): Promise<string> {
  switch (kind) {
    case "sheet": {
      const wb = XLSX.read(buf, { type: "buffer" })
      return wb.SheetNames.map((s) => `## ${s}\n${XLSX.utils.sheet_to_csv(wb.Sheets[s])}`).join("\n\n")
    }
    case "pdf": {
      const { text, totalPages } = await extractText(new Uint8Array(buf), { mergePages: true })
      return text ? `(${totalPages}쪽)\n${text}` : ""
    }
    case "docx": {
      const zip = await JSZip.loadAsync(buf)
      const doc = zip.file("word/document.xml")
      return doc ? docxXmlToText(await doc.async("string")) : ""
    }
    case "text":
      return buf.toString("utf8")
    default:
      return ""
  }
}

/** 경로(normalizeNasPath 를 거친 것) → 모델에 돌려줄 글. 실패는 { error } */
export async function readNasFileText(path: string, from = 0): Promise<{ text: string } | { error: string }> {
  const entry = await statNasFile(path)
  if (!entry) return { error: `파일을 찾지 못했습니다 — ${path} (폴더면 browse_nas, 이름만 알면 search_nas)` }
  const kind = nasReadKind(entry.name)
  if (kind === "hwp") {
    // #297(feat/hwp-read, rhwp) 이 들어오면 여기서 한글 본문을 읽는다
    return { error: `한글(${entry.name.split(".").pop()}) 본문은 아직 여기서 읽지 못합니다 — link_nas_file 로 이어 화면에서 열거나, PDF 로 저장된 같은 문서가 있는지 search_nas 로 찾아보세요.` }
  }
  if (kind === "image") return { error: "이미지는 글로 읽지 않습니다 — link_nas_file 로 이은 뒤 read_file 로 보세요." }
  if (kind === "other") return { error: `이 형식(${entry.name.split(".").pop()})은 본문을 읽지 못합니다 — 텍스트 · PDF · 엑셀 · 워드(docx)만 읽습니다.` }
  if (entry.size !== null && entry.size > NAS_READ_MAX_BYTES) {
    return { error: `${(entry.size / 1024 / 1024).toFixed(1)}MB 라 열지 않았습니다(상한 ${NAS_READ_MAX_BYTES / 1024 / 1024}MB).` }
  }
  const buf = await readBuffer(entry.path)
  if (!buf) return { error: `파일을 열지 못했습니다(상한 ${NAS_READ_MAX_BYTES / 1024 / 1024}MB 를 넘었거나 시놀로지에서 옮겨졌습니다) — ${entry.path}` }
  let raw: string
  try {
    raw = await extract(kind, buf)
  } catch (err) {
    console.error("[nas-read] 본문 뽑기 실패", entry.path, String(err).slice(0, 200))
    return { error: "파일은 열었지만 본문을 뽑지 못했습니다(깨졌거나 암호가 걸린 파일일 수 있습니다)." }
  }
  const c = clipNasText(raw, from)
  const head = clipHeader(entry.path, entry.size, c, KIND_LABEL[kind])
  if (c.total === 0) return { text: `${head}\n\n(본문 글자가 없습니다${kind === "pdf" ? " — 스캔본 PDF 일 수 있습니다" : ""})` }
  return { text: `${head}\n\n${c.text}` }
}
