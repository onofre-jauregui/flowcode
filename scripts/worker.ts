import { setTimeout as sleep } from "node:timers/promises";
import { processNextRun } from "../lib/runs/worker";

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

while (!stopping) {
  try {
    if (!await processNextRun()) await sleep(1600);
  } catch {
    console.error(JSON.stringify({ event: "queue_unavailable" }));
    await sleep(6000);
  }
}
