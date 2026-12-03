// 입력 큐 지킴이 — 실행이 죽어 끝을 알리지 못해도(5분 초과) 화면을 닫아 둔 큐가 영원히 멈추지 않게, 조금 뒤 다시 보내 본다.
import { sleep } from "workflow"
import { watchAgentQueue } from "./steps"

const ROUNDS = 24

export async function agentQueueWatchWorkflow(roomId: string, userId: string) {
  "use workflow"
  for (let i = 0; i < ROUNDS; i++) {
    // 죽은 실행으로 보는 시간(RUNNING_STALE_MS 5분)보다 조금 길게
    await sleep(320_000)
    if (!(await watchAgentQueue(roomId, userId))) return
  }
}
