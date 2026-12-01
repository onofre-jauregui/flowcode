"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { usePathname } from "next/navigation";
import { OriginalLink } from "./original-link";
import { CompanyPicker } from "./company-picker";
import { UsageDashboard } from "./usage-dashboard";
import type { ActivityCategory, Brief, Effort, Run } from "../lib/runs/contracts";

const stages = [
  { key: "resolve", label: "Search", detail: "Find the company" },
  { key: "research", label: "Verify", detail: "Check original sources" },
  { key: "qualification", label: "Review", detail: "Assess activity, fit, and timing" },
  { key: "save", label: "Present", detail: "Show the brief" },
];
const resultTabs = [
  { id: "activity", label: "Current activity" },
  { id: "fit", label: "Flowcode fit" },
  { id: "evidence", label: "Evidence" },
] as const;
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/New_York" });
const compactSidebar = "(max-width: 760px)";
const navigation = [
  { id: "investigation", icon: "plus", label: "New investigation" },
  { id: "history", icon: "history", label: "History" },
  { id: "settings", icon: "settings", label: "Settings" },
] as const;
type View = (typeof navigation)[number]["id"] | "usage";

const sectionPaths: Record<View, string> = { investigation: "/investigations", history: "/history", settings: "/settings", usage: "/settings/usage" };

function subscribeToSidebarWidth(onChange: () => void) {
  const media = window.matchMedia(compactSidebar);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

const icons = {
  plus: "M12 5v14M5 12h14",
  history: "M3 12a9 9 0 1 0 2.7-6.4L3 8m0-4v4h4m5-1v5l3 2",
  settings: "M4 7h16m-16 10h16M9 4v6m6 4v6",
  chevron: "m9 6 6 6-6 6",
  search: "M20 20l-4-4m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z",
  quick: "M6 7h12M6 12h12M6 17h7",
  deep: "M4 5h11M4 10h7M4 15h5m11 5-3-3m1-4a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
} as const;

function WorkspaceIcon({ name }: { name: keyof typeof icons }) {
  return <svg className="workspace-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}

export function Workspace({ email, displayName }: { email?: string; displayName?: string }) {
  const [input, setInput] = useState("");
  const [effort, setEffort] = useState<Effort>("quick");
  const [runs, setRuns] = useState<Run[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const pathname = usePathname();
  const view = navigation.find(item => sectionPaths[item.id] === pathname)?.id ?? (pathname === sectionPaths.usage ? "usage" : "investigation");
  const [sidebarOpen, setSidebarOpen] = useState<boolean | null>(null);
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "error">("loading");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [feedback, setFeedback] = useState<"accept" | "change" | "reject">("accept");
  const [reason, setReason] = useState("");
  const [savedReview, setSavedReview] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState("");
  const requestRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const companyRef = useRef<HTMLInputElement>(null);
  const compact = useSyncExternalStore(subscribeToSidebarWidth, () => window.matchMedia(compactSidebar).matches, () => false);
  const expanded = sidebarOpen ?? !compact;
  const accountName = displayName || email?.split("@")[0] || "Account";
  const run = runs.find(item => item.id === selected);
  const active = run && ["queued", "running"].includes(run.status) ? run : undefined;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/runs", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("Saved investigations could not be loaded.");
        const items: Run[] = await response.json();
        setRuns(current => {
          const latest = new Map(items.map(item => [item.id, item]));
          const retained = current.filter(item => !latest.has(item.id));
          const settled = new Map(current.filter(item => item.status === "complete" || item.status === "failed").map(item => [item.id, item]));
          return [...retained, ...items.map(item => settled.get(item.id) ?? item)];
        });
        setHistoryState("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setHistoryState("error"); });
    return () => controller.abort();
  }, [historyRevision]);

  const activeId = active?.id;
  const activeCreated = active?.created_at;
  useEffect(() => {
    if (!activeId || !activeCreated) return;
    const controller = new AbortController();
    const id = activeId;
    const createdAt = Date.parse(activeCreated);
    let pending = false;
    const timer = window.setInterval(async () => {
      setElapsed(Math.max(0, Math.floor((Date.now() - createdAt) / 1000)));
      if (pending) return;
      pending = true;
      try {
        const response = await fetch("/api/runs/" + id, { signal: controller.signal });
        if (!response.ok) throw new Error("The latest progress is temporarily unavailable.");
        const updated: Run = await response.json();
        setRuns(items => items.map(item => item.id === id ? updated : item));
        setError("");
      } catch {
        if (!controller.signal.aborted) setError("The latest progress is temporarily unavailable.");
      } finally {
        pending = false;
      }
    }, 1500);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [activeId, activeCreated]);

  function openView(next: View, runId: string | null = null) {
    if (pathname !== sectionPaths[next]) window.history.pushState(null, "", sectionPaths[next]);
    if (compact) setSidebarOpen(false);
    if (next === "history") setHistoryRevision(revision => revision + 1);
    if (next === "investigation") {
      setSelected(runId);
      setError("");
      setReviewError("");
      setFeedback("accept");
      setReason("");
      if (!runId) setInput("");
    }
    requestAnimationFrame(() => {
      if (next === "investigation" && !runId) companyRef.current?.focus();
      else mainRef.current?.focus();
    });
  }

  async function startInvestigation() {
    const company = input.trim();
    if (busy || company.length < 2) return;
    const fingerprint = JSON.stringify([company, effort]);
    if (requestRef.current?.fingerprint !== fingerprint) requestRef.current = { fingerprint, key: crypto.randomUUID() };
    setError("");
    setReviewError("");
    setBusy(true);
    try {
      const response = await fetch("/api/runs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ company, effort, requestKey: requestRef.current.key }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not start research.");
      requestRef.current = null;
      setElapsed(0);
      setRuns(items => [data, ...items.filter(item => item.id !== data.id)]);
      setSelected(data.id);
      requestAnimationFrame(() => mainRef.current?.focus());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not start research.");
    } finally {
      setBusy(false);
    }
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!run || busy) return;
    setReviewError("");
    setBusy(true);
    try {
      const response = await fetch("/api/runs/" + run.id, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verdict: feedback, reason }),
      });
      if (!response.ok) throw new Error("Could not save feedback.");
      setSavedReview(run.id);
      setReason("");
    } catch {
      setReviewError("Could not save feedback. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace" data-sidebar={sidebarOpen === null ? "auto" : expanded ? "expanded" : "collapsed"}>
      <header className="topbar">
        <div className="brand"><span className="workspace-brand-mark" aria-hidden="true">F</span><strong>Flowcode</strong><span className="brand-product">Prospect Review</span></div>
        <button type="button" className="workspace-account" aria-label={`Account settings for ${accountName}`} onClick={() => openView("settings")}>
          <span className="workspace-avatar" aria-hidden="true">{Array.from(accountName)[0].toLocaleUpperCase()}</span><span className="workspace-account-name">{accountName}</span>
        </button>
      </header>
      <div className="shell">
        <aside className="sidebar">
          <button type="button" className="sidebar-toggle" aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
            title={expanded ? "Collapse sidebar" : "Expand sidebar"} aria-controls="workspace-navigation" aria-expanded={expanded}
            onClick={() => setSidebarOpen(!expanded)}><WorkspaceIcon name="chevron" /></button>
          <nav id="workspace-navigation" className="workspace-navigation" aria-label="Workspace">
            {navigation.map(({ id, icon, label }) => <button type="button" key={id} className="workspace-nav-button"
              aria-current={(view === id && (id !== "investigation" || !run)) || (view === "usage" && id === "settings") ? "page" : undefined}
              title={label} onClick={() => openView(id)}><WorkspaceIcon name={icon} /><span>{label}</span></button>)}
          </nav>
        </aside>
        <main id="main" className="workspace-main" ref={mainRef} tabIndex={-1}>
          {view === "history" && <InvestigationHistory runs={runs} state={historyState} onOpen={id => openView("investigation", id)}
            onRetry={() => { setHistoryState("loading"); setHistoryRevision(revision => revision + 1); }}
            onNew={() => openView("investigation")} />}
          {view === "usage" && <UsageDashboard onBack={() => openView("settings")} />}
          {view === "settings" && <>
            <header className="headline"><h1>Settings</h1></header>
            <section className="workspace-settings" aria-labelledby="settings-account">
              <h2 id="settings-account">Account</h2>
              <dl><dt>Signed in as</dt><dd>{email || accountName}</dd></dl>
              <form action="/auth/sign-out" method="post"><button className="workspace-secondary" type="submit">Sign out</button></form>
            </section>
            <button className="workspace-settings usage-entry" type="button" onClick={() => openView("usage")}>
              <span><strong>Usage &amp; costs</strong><small>Explore system-wide spend, latency, and individual runs.</small></span>
              <WorkspaceIcon name="chevron" />
            </button>
          </>}
          {view === "investigation" && <>
            {!run && <>
              <header className="headline">
                <h1>New investigation</h1>
                <p>Research a company’s campaigns, products, and initiatives to see where Flowcode could help.</p>
              </header>
              <form className="search-panel" onSubmit={event => event.preventDefault()}>
                <label htmlFor="company">Company name or website</label>
                <CompanyPicker value={input} change={setInput} inputRef={companyRef}><WorkspaceIcon name="search" /></CompanyPicker>
                <ResearchDepth effort={effort} onChange={setEffort} />
                <div className="controls"><button type="button" className="primary" disabled={busy} onClick={event => { if (event.currentTarget.form?.reportValidity()) void startInvestigation(); }}>{busy ? "Starting…" : "Start investigation"}</button></div>
              </form>
            </>}
            {run && !run.result && <header className="headline"><h1>{run.input}</h1><p>{run.effort === "deep" ? "Deep research" : "Quick research"}</p></header>}
            {error && <p className="notice" role="status">{error}</p>}
            {!run?.result && <InvestigationProgress run={run} />}
            {active && <section className="brief-placeholder" aria-live="polite"><h2>Researching {active.input}</h2><p>{active.stage === "queued" ? "Waiting for a worker." : active.stage === "retry_scheduled" ? "Another attempt is scheduled." : "Research in progress."} {elapsed >= 10 && <span>{elapsed} seconds elapsed.</span>}</p></section>}
            {run?.status === "failed" && <section className="brief-placeholder" role="status"><h2>Run failed</h2><p>This investigation reached its retry limit. Start a new investigation to try again.</p></section>}
            {run?.result && <Result key={run.id} brief={run.result} effort={run.effort}>
              <form className="review" onSubmit={review}>
                <label htmlFor="verdict">User feedback</label>
                <div className="review-row"><select id="verdict" value={feedback} onChange={event => setFeedback(event.target.value as typeof feedback)}><option value="accept">Useful</option><option value="change">Needs a change</option><option value="reject">Not useful</option></select>
                  <input aria-label="Feedback note" value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} placeholder="Add a note (optional)" />
                  <button className="quiet-button" disabled={busy}>Save feedback</button></div>
                {savedReview === run.id && <p role="status">Feedback saved.</p>}{reviewError && <p role="alert">{reviewError}</p>}
              </form>
            </Result>}
          </>}
        </main>
      </div>
    </div>
  );
}

function InvestigationHistory({ runs, state, onOpen, onRetry, onNew }: {
  runs: Run[];
  state: "loading" | "ready" | "error";
  onOpen: (id: string) => void;
  onRetry: () => void;
  onNew: () => void;
}) {
  return <>
    <header className="headline"><h1>History</h1><p>Reopen an investigation to review its findings, Flowcode fit, and sources.</p></header>
    {state === "loading" && <p className="workspace-empty" role="status">Loading investigations…</p>}
    {state === "error" && <div className="workspace-empty"><p role="alert">Saved investigations could not be loaded.</p><button className="workspace-secondary" type="button" onClick={onRetry}>Try again</button></div>}
    {state === "ready" && !runs.length && <div className="workspace-empty"><p>No investigations yet.</p><button className="workspace-secondary" type="button" onClick={onNew}>Start an investigation</button></div>}
    {!!runs.length && <ul className="history">
      {runs.map(run => {
        const status = run.status === "failed" ? "Run failed" : run.status === "complete" ? null
          : run.status === "running" ? "In progress" : run.stage === "retry_scheduled" ? "Retry scheduled" : "Queued";
        return <li key={run.id}><button type="button" className="history-entry" onClick={() => onOpen(run.id)}>
          <span><strong>{run.result?.company ?? run.input}</strong><small>{date.format(new Date(run.created_at))} · {run.effort === "deep" ? "Deep" : "Quick"}</small></span>
          {status && <span className="status">{status}</span>}
          <WorkspaceIcon name="chevron" />
        </button>{run.result?.domain && <div className="history-domain"><OriginalLink url={run.result.domain} domain /></div>}</li>;
      })}
    </ul>}
  </>;
}

function InvestigationProgress({ run }: { run?: Run }) {
  const current = run?.status === "running" ? stages.findIndex(stage => stage.key === run.stage) : -1;
  const completed = run?.status === "complete" ? stages.length : Math.max(0, current);
  const reached = current >= 0 ? current : Math.min(completed, stages.length - 1);
  const nodePosition = (index: number) => `${100 * index / (stages.length - 1)}%`;
  const stageState = (index: number) => index === current ? "active" : index < completed ? "done" : "pending";
  let status = "Ready to search";
  if (current >= 0) status = `${stages[current].label} · Step ${current + 1} of ${stages.length}`;
  else if (run?.status === "complete") status = "Complete";
  else if (run?.status === "failed") status = "Run failed";
  else if (run?.stage === "retry_scheduled") status = "Retry scheduled";
  else if (run?.status === "queued") status = "Queued";
  else if (run?.status === "running") status = "Research in progress";

  return <section className="workflow" aria-label="Research status">
    <div className="workflow-header"><strong>Research status</strong>{run?.status !== "complete" && <span role="status">{status}</span>}</div>
    <div className="workflow-meter" role="progressbar" aria-label="Investigation progress"
      aria-valuemin={0} aria-valuemax={stages.length} aria-valuenow={completed} aria-valuetext={status}>
      <div className="workflow-track" aria-hidden="true">
        <span style={{ width: nodePosition(reached) }} />
      </div>
      {stages.map((stage, index) => <span className="workflow-node" key={stage.key}
        data-state={stageState(index)} style={{ left: nodePosition(index) }} aria-hidden="true" />)}
    </div>
    <ol className="progress" aria-label="Research stages">
      {stages.map((stage, index) => <li key={stage.key}
        data-state={stageState(index)}
        aria-current={index === current ? "step" : undefined}>
        <strong>{stage.label}</strong><span>{stage.detail}</span>
      </li>)}
    </ol>
  </section>;
}

const depths = [
  { value: "quick", label: "Quick", detail: "Scan the strongest public sources for a first look." },
  { value: "deep", label: "Deep", detail: "Check more public sources across additional channels." },
] as const;

function ResearchDepth({ effort, onChange }: { effort: Effort; onChange: (effort: Effort) => void }) {
  return <fieldset className="depth">
    <legend>Research depth</legend>
    <div className="research-options">
      {depths.map(({ value, label, detail }) => <label className="depth-option" key={value}>
        <input type="radio" name="effort" value={value} checked={effort === value}
          aria-labelledby={`depth-${value}-label`} aria-describedby={`depth-${value}-hint`} onChange={() => onChange(value)} />
        <span className="research-option-body">
          <span className="research-icon"><WorkspaceIcon name={value} /></span>
          <span className="research-option-text"><strong id={`depth-${value}-label`}>{label} research</strong>
            <span id={`depth-${value}-hint`}>{detail}</span></span>
          <span className="research-indicator" aria-hidden="true" />
        </span>
      </label>)}
    </div>
  </fieldset>;
}

const activityGroups = [
  { id: "campaign", title: "Campaigns" },
  { id: "initiative", title: "Initiatives" },
  { id: "product", title: "Products" },
  { id: "other", title: "Other verified findings" },
] as const;
const activityStatus = { current: "Current", upcoming: "Upcoming", ended: "Ended", unconfirmed: "Timing unconfirmed" } as const;

function Result({ brief, effort, children }: { brief: Brief; effort: Effort; children: React.ReactNode }) {
  const [tabIndex, setTabIndex] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingFocus.current) return;
    document.getElementById(pendingFocus.current)?.focus();
    pendingFocus.current = null;
  }, [tabIndex]);

  const groupFor = (finding: NonNullable<Brief["findings"]>[number]): ActivityCategory =>
    finding.activityStatus === "current" || finding.activityStatus === "upcoming" ? finding.category ?? "other" : "other";
  let activityNumber = 0;
  const groups = activityGroups.map(group => ({ ...group, findings: (brief.findings ?? [])
    .filter(finding => groupFor(finding) === group.id).map(finding => ({ ...finding, number: ++activityNumber })) }));
  const findings = groups.flatMap(group => group.findings);
  const sources = brief.evidence.map((source, index) => ({ ...source, number: index + 1 }));
  const uses = [...brief.proposals, ...(brief.possibleUses ?? [])].map((use, index) => {
    const bySource = findings.filter(finding => finding.evidenceIds.some(id => use.evidenceIds.includes(id)));
    const linked = use.findingIds ? findings.filter(finding => use.findingIds?.includes(finding.id)) : bySource.length === 1 ? bySource : [];
    return { ...use, number: index + 1, linked };
  });

  function jumpTo(tab: number, id: string) {
    pendingFocus.current = id;
    setTabIndex(tab);
  }

  function sourceLinks(ids: readonly string[]) {
    const matches = sources.filter(source => ids.includes(source.id));
    return matches.length ? <div className="reference-links" aria-label="Supporting sources">
      {matches.map(source => <OriginalLink key={source.id} url={source.url}>Source {source.number} · {source.publisher}</OriginalLink>)}
    </div> : <p className="finding-meta">No source excerpt saved.</p>;
  }

  return <section className="result" aria-label="Investigation brief">
    <div className="result-heading">
      <div><h1>{brief.company}</h1><p className="metadata">{brief.domain && <><OriginalLink url={brief.domain} domain /> · </>}{date.format(new Date(brief.asOf))} · {brief.demo ? "Saved example" : effort === "deep" ? "Deep research" : "Quick research"}</p></div>
    </div>
    <div className="tabs" role="tablist" aria-label="Brief sections">
      {resultTabs.map(({ id, label }, index) => <button type="button" role="tab" key={id} id={`tab-${id}`}
        aria-controls={`panel-${id}`} aria-selected={tabIndex === index} tabIndex={tabIndex === index ? 0 : -1}
        ref={element => { tabRefs.current[index] = element; }} onClick={() => setTabIndex(index)}
        onKeyDown={event => {
          const last = resultTabs.length - 1;
          const next = event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
            : event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
            : event.key === "Home" ? 0 : event.key === "End" ? last : null;
          if (next === null) return;
          event.preventDefault();
          setTabIndex(next);
          tabRefs.current[next]?.focus();
        }}>{label}</button>)}
    </div>
    <div className="result-body" role="tabpanel" id="panel-activity" aria-labelledby="tab-activity" tabIndex={0} hidden={tabIndex !== 0}>
      {!findings.length && <p className="activity-summary">{brief.summary}</p>}
      {groups.filter(group => group.id !== "other" || group.findings.length).map(group => <section className="activity-group" key={group.id}>
        <h3>{group.title}</h3>
        {group.findings.length ? <ul className="findings">{group.findings.map(finding => <li className="finding" key={finding.id} id={`activity-${finding.number}`} tabIndex={-1}>
          <p className="finding-meta">Activity {finding.number} · {activityStatus[finding.activityStatus ?? "unconfirmed"]}</p>
          <p>{finding.claim}</p>
          {sourceLinks(finding.evidenceIds)}
        </li>)}</ul> : <p className="finding-meta">None verified in this investigation.</p>}
      </section>)}
    </div>
    <div className="result-body" role="tabpanel" id="panel-fit" aria-labelledby="tab-fit" tabIndex={0} hidden={tabIndex !== 1}>
      {uses.length === 0 && <p>The evidence collected did not establish a Flowcode use for the activities found.</p>}
      {uses.map(use => <article className="application" key={use.id} id={`fit-${use.number}`} tabIndex={-1}>
        <p className="finding-meta">Fit {use.number} · {use.condition ? "Possible fit" : "Recommended use"}</p>
        <h3>{use.placement}</h3>
        <dl>
          <dt>What to do</dt><dd>{use.action}</dd>
          <dt>What Flowcode offers</dt><dd>{use.capability}</dd>
          <dt>What to measure</dt><dd>{use.metric}</dd>
          {use.condition && <><dt>Before proceeding</dt><dd>{use.condition}</dd></>}
        </dl>
        {!!use.linked.length && <div className="reference-links" aria-label="Related company activity">
          {use.linked.map(finding => <button type="button" key={finding.id} onClick={() => jumpTo(0, `activity-${finding.number}`)}>Activity {finding.number}</button>)}
        </div>}
        {sourceLinks(use.evidenceIds)}
      </article>)}
    </div>
    <div className="result-body" role="tabpanel" id="panel-evidence" aria-labelledby="tab-evidence" tabIndex={0} hidden={tabIndex !== 2}>
      {!sources.length && <p>No supporting source excerpts were saved for this investigation.</p>}
      {sources.map(source => <article className="evidence-item" key={source.id} id={`source-${source.number}`} tabIndex={-1}>
        <p className="finding-meta">Source {source.number}</p>
        <h3><OriginalLink url={source.url}>{source.publisher || source.url}</OriginalLink></h3>
        <blockquote>{source.passage}</blockquote>
        <p className="finding-meta">{source.publishedAt && `Published ${date.format(new Date(source.publishedAt))} · `}Captured {date.format(new Date(source.retrievedAt))}</p>
        <div className="reference-links" aria-label="Items supported by this source">
          {findings.filter(finding => finding.evidenceIds.includes(source.id)).map(finding => <button type="button" key={finding.id} onClick={() => jumpTo(0, `activity-${finding.number}`)}>Activity {finding.number}</button>)}
          {uses.filter(use => use.evidenceIds.includes(source.id)).map(use => <button type="button" key={use.id} onClick={() => jumpTo(1, `fit-${use.number}`)}>Fit {use.number}</button>)}
        </div>
      </article>)}
      {!!brief.channels.length && <p className="coverage">Coverage · {brief.channels.join(" · ")}</p>}
    </div>
    {children}
  </section>;
}
