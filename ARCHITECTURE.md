# Research workflow

| Stage | Implementation | Failure handling and tradeoff |
| --- | --- | --- |
| Pick a company | Exa company search, optional Jev reranking in `app/api/company-suggestions` | If reranking is unavailable, retain search order. The user selects the domain or enters it directly. |
| Accept a run | Authenticated Next.js API, Supabase Auth and Postgres workspace policies | Idempotency keys prevent duplicate submissions. Leases fence competing worker attempts. |
| Identify and discover | `lib/research/collect.ts`, Exa, Perplexity in Deep | Confirm identity with a literal quote. Ambiguity can end a run before activity discovery. Independent searches can return different sources. |
| Read and verify | Publisher retrieval, fresh Exa Contents on timeout, Claude structured output | Extract in small batches. Reject unmatched quotes. Distinguish the publication date, retrieval date and activity window. |
| Generate uses | Verified findings, placement evidence, Flowcode capability catalog | Check both the audience setting and destination. Preserve partial findings. Record when a fallback supplied an idea. |
| Save and review | Run, evidence, usage and private audit records in Supabase | Worker, model and prompt versions make historical results interpretable. Inspect attempt events with `scripts/audit-run.sql`. |

Quick and Deep have research deadlines of 135 and 205 seconds. Each structured call can retry an explicit output truncation once. Recorded usage and elapsed time allow comparison on real runs. Broad discovery increases cost and still cannot guarantee exhaustive coverage.
