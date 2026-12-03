// 화면의 큐 — 서버가 준 큐에, 아직 서버가 받았다고 하지 않은 글(saving)을 뒤에 남긴다. 시험: queue-view.test.ts
export function mergeQueue<T extends { clientId: string; saving?: boolean }>(prev: T[], server: T[]): T[] {
  const ids = new Set(server.map((i) => i.clientId))
  return [...server, ...prev.filter((i) => i.saving && !ids.has(i.clientId))]
}
