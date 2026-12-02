// 웹 도구 실행 — 정의는 lib/tools/defs-web.ts.
import type { Caller } from "@/lib/omnis-mcp"
import { IS_DEMO } from "@/lib/demo"
import { webSearch, searchToolText } from "@/lib/web/search"
import { fetchPage, pageToolText } from "@/lib/web/fetch-page"
import { str } from "./planned"
import type { WebReadName } from "./defs-web"

export async function runWebRead(name: WebReadName, args: Record<string, unknown>, caller: Caller): Promise<{ text: string } | { error: string }> {
  if (IS_DEMO) return { error: "시연용 사이트에서는 웹에 나가지 않습니다." }
  switch (name) {
    case "web_search": {
      const r = await webSearch(str(args.query), caller.userId)
      return "error" in r ? r : { text: searchToolText(r) }
    }
    case "web_fetch": {
      const url = str(args.url).trim()
      if (!url) return { error: "열 주소(url)를 주세요." }
      const p = await fetchPage(url)
      return "error" in p ? p : { text: pageToolText(p, Number(args.from) || 0) }
    }
  }
}
