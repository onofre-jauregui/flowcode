export type Audit = (event: string, detail: unknown) => void;
export type AuditRecord = { seq: number; at: string; event: string; detail: unknown };

// Queue independent provider events without serializing the research calls.
// Completion waits for every write, including a retry of a temporarily failed batch.
export function createAuditWriter(write: (batch: AuditRecord[]) => Promise<void>) {
  let sequence = 0;
  let pending: AuditRecord[] = [];
  let running: Promise<void> | undefined;
  let failure: unknown;
  const drain = async () => {
    while (pending.length) {
      const batch = pending.splice(0, 12);
      try {
        await write(batch);
      } catch (error) {
        pending = batch.concat(pending);
        failure = error;
        break;
      }
    }
  };
  const start = () => {
    running ??= Promise.resolve().then(drain).finally(() => { running = undefined; });
    return running;
  };
  const record: Audit = (event, detail) => {
    // SDK schemas contain local parsing helpers. Persist their JSON wire representation.
    const snapshot: unknown = JSON.parse(JSON.stringify(detail));
    pending.push({ seq: ++sequence, at: new Date().toISOString(), event, detail: snapshot });
    if (!failure) void start();
  };
  return { record, async flush() {
    await running;
    failure = undefined;
    if (pending.length) await start();
    if (failure) throw failure;
  } };
}

export function failureInfo(error: unknown) {
  if (!(error instanceof Error)) return { type: "unknown" };
  // Avoid arbitrary transport messages, which can contain headers or credentials.
  return { type: error.name, status: "status" in error && typeof error.status === "number" ? error.status : undefined,
    reason: /^(Identify|Extract|Independently|Design|Verify) (validation:|stopped:|returned no text)/.test(error.message)
      ? error.message.slice(0, 400) : undefined };
}
