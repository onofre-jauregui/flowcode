"use client";

import Image from "next/image";
import { OriginalLink } from "./original-link";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

type Company = { name: string; domain: string; description: string };
type Props = { value: string; change: (value: string) => void; inputRef: RefObject<HTMLInputElement | null>; children: ReactNode };

function CompanyMark({ company }: { company: Company }) {
  const [state, setState] = useState<"loading" | "ready" | "missing">("loading");
  return <span className="match-mark" aria-hidden="true">
    {state !== "ready" && company.name[0]?.toUpperCase()}
    {state !== "missing" && <Image unoptimized alt="" width={22} height={22} draggable={false}
      referrerPolicy="no-referrer" data-ready={state === "ready"}
      src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(company.domain)}&sz=64`}
      onLoad={() => setState("ready")} onError={() => setState("missing")} />}
  </span>;
}

export function CompanyPicker({ value, change, inputRef, children }: Props) {
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState<Company | null>(null);
  const [active, setActive] = useState(-1);
  const [more, setMore] = useState(false);
  const [reply, setReply] = useState<{ query: string; companies: Company[]; failed?: boolean } | null>(null);
  const ignoreFocus = useRef(false);
  const query = value.trim();
  const visible = open && query.length >= 2;
  const current = reply?.query === query ? reply : null;
  const companies = current?.companies ?? [];
  const shown = more ? companies : companies.slice(0, 3);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch("/api/company-suggestions", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query }), signal: controller.signal });
        if (!r.ok) throw new Error();
        const matches: Company[] = await r.json();
        if (!controller.signal.aborted) setReply({ query, companies: matches });
      } catch {
        if (!controller.signal.aborted) setReply({ query, companies: [], failed: true });
      }
    }, 320);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, visible]);

  function choose(company?: Company) {
    setConfirmed(company ?? null);
    change(company?.domain ?? query);
    setOpen(false);
    setActive(-1);
    ignoreFocus.current = true;
    inputRef.current?.focus();
    ignoreFocus.current = false;
  }

  return <div className="company-picker" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
    onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); inputRef.current?.focus(); setOpen(false); } }}>
    <div className="input-frame">{children}
      <input id="company" name="company" ref={inputRef} value={value} required minLength={2} maxLength={200}
        role="combobox" aria-autocomplete="list" autoComplete="off" aria-expanded={visible} aria-controls={visible ? "company-matches" : undefined}
        aria-activedescendant={visible && shown[active] ? "company-match-" + active : undefined}
        placeholder="Company name, description, or domain"
        onFocus={() => { if (!ignoreFocus.current && !confirmed) setOpen(true); }}
        onChange={e => { change(e.target.value); setConfirmed(null); setOpen(true); setMore(false); setActive(-1); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); if (visible && shown[active]) choose(shown[active]); }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault(); setOpen(true);
            if (shown.length) {
              const idx = e.key === "ArrowDown" ? (active + 1) % shown.length : (active <= 0 ? shown.length : active) - 1;
              setActive(idx); document.getElementById("company-match-" + idx)?.scrollIntoView({ block: "nearest" });
            }
          }
        }} />
    </div>
    {confirmed && confirmed.domain === value && <p className="company-confirmed" role="status">Selected · {confirmed.name} · <OriginalLink url={confirmed.domain} domain /></p>}
    {visible && <div className="company-popup">
      <div className="match-caption">Company matches</div>
      <div id="company-matches" role="listbox" aria-label="Company matches" className="match-list">
        {shown.map((item, i) => <div role="option" aria-selected={active === i} key={item.domain} id={"company-match-" + i}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(item)} className="match-option">
          <CompanyMark company={item} />
          <span className="match-copy"><strong>{item.name}</strong><small>{item.domain}</small>{item.description && <span>{item.description}</span>}</span>
        </div>)}
      </div>
      {!shown.length && <p role="status" className="match-message">{!current ? "Finding companies…" : current.failed ? "Company lookup is unavailable." : "No matching companies found."}</p>}
      <div className="match-actions">
        {companies.length > 3 && <button type="button" aria-expanded={more} onClick={() => { setMore(!more); setActive(-1); }}>{more ? "Show fewer" : "Show more"}</button>}
        <button type="button" onClick={() => choose()}>Use my entry</button>
      </div>
    </div>}
  </div>;
}
