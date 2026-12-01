import { Fragment, useEffect, useState } from "react";
import styles from "./usage-dashboard.module.css";

type Run = { id: string; input: string; effort: string; status: string; created_at: string; attempt: number; seconds: number | null; priced_usd: number | null; partial: boolean };
type Report = { overview: { runs: number; partial: number; priced_usd: number | null; median: number | null; p95: number | null }; runs: Run[] };
type Trace = { calls: { attempt: number; kind: string; call_no: number; provider: string; started_at: string; ended_at: string | null; outcome: string; estimated_usd: number | null; price_basis: string | null }[]; events: { attempt: number; stage: string; time: string }[] };
const money = (n: number | null) => n === null ? "Unknown" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 5 }).format(n);
const duration = (n: number | null) => n === null ? "—" : n.toFixed(1) + "s";

function useReport<T>(url: string) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error(response.status === 401 ? "Sign in to view usage." : "Usage could not be loaded.");
      const data: T = await response.json();
      if (!controller.signal.aborted) setResult({ data });
    }).catch((error: Error) => { if (!controller.signal.aborted) setResult({ error: error.message }); });
    return () => controller.abort();
  }, [url]);
  return result;
}

function RunTrace({ run }: { run: Run }) {
  const { data, error } = useReport<Trace>("/api/usage?run=" + run.id);
  return <div className={styles.detail}><b>Run {run.id}</b><p>{run.status} · {run.attempt} worker attempts</p>
    {!data && <p role="status">{error || "Loading trace…"}</p>}
    {data?.events.map((e,i) => <div key={i}>Attempt {e.attempt} · {e.stage} · {new Date(e.time).toLocaleTimeString()}</div>)}
    {data && <h3>Provider calls</h3>}
    {data?.calls.map(c => <div className={styles.call} key={[c.attempt,c.kind,c.call_no].join("-")}>
      <b>{c.provider}</b> · Attempt {c.attempt} · {c.outcome} · {duration(c.ended_at ? (Date.parse(c.ended_at)-Date.parse(c.started_at))/1000 : null)} · {money(c.estimated_usd)}
      <small>{c.price_basis || "Charge unavailable"}</small></div>)}
    {data && !data.calls.length && <p>No provider calls recorded.</p>}
  </div>;
}

function Period({ days }: { days: number }) {
  const { data, error } = useReport<Report>("/api/usage?days=" + days);
  const [filter, setFilter] = useState("All");
  const [expanded, setExpanded] = useState("");
  const [limit, setLimit] = useState(10);
  if (!data) return <p role="status">{error || "Loading run records…"}</p>;
  const o = data.overview;
  const rows = data.runs.filter(r => filter === "All" || filter.toLowerCase() === r.effort);
  return <><section className={styles.hero} aria-label="System overview"><h2>System overview</h2>
    <div className={styles.metrics}><div className={styles.metric}>Estimated provider spend<strong>{money(o.priced_usd)}</strong><small>{o.partial} of {o.runs} runs have incomplete pricing</small></div>
    <div className={styles.metric}>Median run latency<strong>{duration(o.median)}</strong><small>95th percentile · {duration(o.p95)}</small></div></div>
    <p>All workspaces · {o.runs} runs · Includes queue time. Spend covers priced provider calls only.</p></section>
    <div className={styles.toolbar}><h2>Workspace runs</h2><div className={styles.filters}>{["All","Quick","Deep"].map(f =>
      <button key={f} aria-pressed={f === filter} onClick={() => { setFilter(f); setLimit(10); }}>{f}</button>)}</div></div>
    <div className={styles.ledger}><div className={styles.columns}><span>Company</span><span>Mode</span><span>Latency</span><span>Est. cost</span><span /></div>
    {rows.slice(0,limit).map(r => <Fragment key={r.id}><button className={styles.entry} aria-expanded={expanded === r.id} onClick={() => setExpanded(expanded === r.id ? "" : r.id)}>
      <span><b>{r.input}</b><small>{new Date(r.created_at).toLocaleDateString()} · {r.status}</small></span><span>{r.effort}</span><span>{duration(r.seconds)}</span>
      <span>{money(r.priced_usd)}{r.partial && r.priced_usd !== null && <small>Partial</small>}</span><span>{expanded === r.id ? "−" : "+"}</span></button>
      {expanded === r.id && <RunTrace run={r} />}</Fragment>)}
    {rows.length === 0 && <p>No runs in this period.</p>}
    {rows.length > limit && <button className={styles.more} onClick={() => setLimit(limit+20)}>Show more runs</button>}</div></>;
}

export function UsageDashboard({ onBack }: { onBack: () => void }) {
  const [days, setDays] = useState(7);
  return <section className={styles.page}><nav aria-label="Breadcrumb"><button className={styles.back} onClick={onBack}>Settings</button> / Usage &amp; costs</nav>
    <div className={styles.heading}><h1>Usage &amp; costs</h1><select aria-label="Reporting period" value={days} onChange={e => setDays(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={3}>Last 3 days</option></select></div>
    <Period key={days} days={days}/></section>;
}
