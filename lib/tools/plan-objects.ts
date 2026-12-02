// 옴니스 코어 일반 읽기 도구 실행(P5) — 정의 lib/tools/defs-objects.ts, 본체 lib/objects/read.ts.
// 부르는 사람(Caller)마다 보는 사람의 토큰을 한 번 계산해(lib/objects/viewer.ts) 모든 결과를 canSee 로 거른다.
import type { Caller } from "@/lib/omnis-mcp"
import { describeType, getObject, listObjects, type ReadCtx } from "@/lib/objects/read"
import { prismaObjectStore } from "@/lib/objects/store"
import { viewerForCaller } from "@/lib/objects/viewer"
import type { ObjectReadName } from "./defs-objects"

const RUN = { describe_type: describeType, list_objects: listObjects, get_object: getObject } as const

export async function runObjectRead(name: ObjectReadName, args: Record<string, unknown>, caller: Caller) {
  const ctx: ReadCtx = { viewer: await viewerForCaller(caller), store: prismaObjectStore }
  return RUN[name](args, ctx)
}
