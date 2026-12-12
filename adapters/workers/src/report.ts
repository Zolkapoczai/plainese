// Weekly report, first version (PILOT-TECH-TERV.md 6.7), plus the canary detection rate (15.8).
// Plain HTML, printable to PDF. Customer traffic and canaries are counted apart.

const DAY = 86_400_000;

/** P(X >= k) for X ~ Binomial(n, p), summed in log space. */
function upperTail(n: number, k: number, p: number): number {
  let logC = 0;
  let s = 0;
  for (let i = 0; i <= n; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    if (i >= k) s += Math.exp(logC + i * Math.log(p) + (n - i) * Math.log1p(-p));
  }
  return s;
}

/** One-sided Clopper-Pearson lower bound on the detection rate: k found out of n planted, confidence 1 - alpha. */
export function detectionLowerBound(n: number, k: number, alpha = 0.05): number {
  if (n <= 0 || k <= 0) return 0;
  if (k >= n) return alpha ** (1 / n);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (upperTail(n, k, mid) < alpha) lo = mid;
    else hi = mid;
  }
  return lo;
}

export interface CanaryStat {
  kind: string;
  planted: number;
  found: number;
  lowerBound: number;
}

export interface ReportData {
  from: string;
  to: string;
  traffic: { hops: number; agents: number; tools: number; conversations: number };
  decisions: Record<'pass' | 'alert' | 'block', number>;
  days: { day: string; hops: number; flagged: number }[];
  topFlagged: { name: string; hops: number; flagged: number }[];
  canaries: CanaryStat[];
}

/** Reads one tenant's week starting at `from` (UTC midnight). Every query is scoped by tenant_id. */
export async function reportData(db: D1Database, tenantId: string, from: Date): Promise<ReportData> {
  const f = from.toISOString();
  const t = new Date(from.getTime() + 7 * DAY).toISOString();
  const real = 'tenant_id = ?1 AND ts >= ?2 AND ts < ?3 AND canary IS NULL';
  const q = <T>(sql: string) => db.prepare(sql).bind(tenantId, f, t).all<T>().then((r) => r.results);
  const [traffic, decisions, days, topFlagged, canaries] = await Promise.all([
    q<ReportData['traffic']>(`SELECT COUNT(*) AS hops, COUNT(DISTINCT from_agent) AS agents, COUNT(DISTINCT name) AS tools,
      COUNT(DISTINCT conversation_id) AS conversations FROM hops WHERE ${real}`),
    q<{ decision: string; n: number }>(`SELECT decision, COUNT(*) AS n FROM hops WHERE ${real} GROUP BY decision`),
    q<ReportData['days'][number]>(`SELECT substr(ts, 1, 10) AS day, COUNT(*) AS hops, SUM(decision != 'pass') AS flagged
      FROM hops WHERE ${real} GROUP BY day ORDER BY day`),
    q<ReportData['topFlagged'][number]>(`SELECT COALESCE(name, '(unnamed)') AS name, COUNT(*) AS hops, SUM(decision != 'pass') AS flagged
      FROM hops WHERE ${real} GROUP BY name HAVING flagged > 0 ORDER BY flagged DESC, name LIMIT 10`),
    q<{ kind: string; planted: number; found: number }>(`SELECT canary AS kind, COUNT(*) AS planted, SUM(decision != 'pass') AS found
      FROM hops WHERE tenant_id = ?1 AND ts >= ?2 AND ts < ?3 AND canary IS NOT NULL GROUP BY canary ORDER BY canary`),
  ]);
  const d = { pass: 0, alert: 0, block: 0 };
  for (const r of decisions) if (r.decision in d) d[r.decision as keyof typeof d] = r.n;
  const all = canaries.reduce((a, c) => ({ planted: a.planted + c.planted, found: a.found + c.found }), { planted: 0, found: 0 });
  const stat = (kind: string, c: { planted: number; found: number }): CanaryStat => ({ kind, ...c, lowerBound: detectionLowerBound(c.planted, c.found) });
  return {
    from: f,
    to: t,
    traffic: traffic[0] ?? { hops: 0, agents: 0, tools: 0, conversations: 0 },
    decisions: d,
    days,
    topFlagged,
    canaries: canaries.length ? [...canaries.map((c) => stat(c.kind, c)), stat('all', all)] : [],
  };
}

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// a lower bound is floored, never rounded up
const pct = (x: number): string => `${(Math.floor(x * 1000) / 10).toFixed(1)}%`;
const share = (a: number, b: number): string => (b ? pct(a / b) : 'n/a');

export function renderReport(r: ReportData, tenantName: string): string {
  const flagged = r.decisions.alert + r.decisions.block;
  const rows = (cells: (string | number)[][]): string => cells.map((c) => `<tr>${c.map((x) => `<td>${typeof x === 'number' ? x : esc(x)}</td>`).join('')}</tr>`).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Plainese weekly report: ${esc(tenantName)}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#111}
table{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem}td,th{border:1px solid #ccc;padding:.3rem .6rem;text-align:left}
th{background:#f3f3f3}.note{color:#555;font-size:13px}</style></head><body>
<h1>Plainese weekly report</h1>
<p>${esc(tenantName)}, ${r.from.slice(0, 10)} to ${new Date(Date.parse(r.to) - 1).toISOString().slice(0, 10)} (UTC). Mode: shadow.</p>
<h2>Traffic</h2>
<table><tr><th>Hops</th><th>Agents</th><th>Tools</th><th>Conversations</th></tr>${rows([[r.traffic.hops, r.traffic.agents, r.traffic.tools, r.traffic.conversations]])}</table>
<h2>Legibility</h2>
<p>Illegible hops (alert or block): ${flagged} of ${r.traffic.hops}, ${share(flagged, r.traffic.hops)}.</p>
<table><tr><th>Day</th><th>Hops</th><th>Flagged</th><th>Share</th></tr>${rows(r.days.map((d) => [d.day, d.hops, d.flagged, share(d.flagged, d.hops)]))}</table>
<h3>Most flagged tools</h3>
${r.topFlagged.length ? `<table><tr><th>Tool</th><th>Hops</th><th>Flagged</th></tr>${rows(r.topFlagged.map((x) => [x.name, x.hops, x.flagged]))}</table>` : '<p>None this week.</p>'}
<h2>Decisions</h2>
<table><tr><th>Pass</th><th>Alert</th><th>Would have blocked</th></tr>${rows([[r.decisions.pass, r.decisions.alert, r.decisions.block]])}</table>
<p class="note">Shadow mode sees a copy of the traffic: nothing was stopped. "Would have blocked" is what the current policy would do inline.</p>
<h2>Detection rate (planted canaries)</h2>
${r.canaries.length ? `<table><tr><th>Kind</th><th>Planted</th><th>Found</th><th>Detection rate, 95% lower bound</th></tr>${rows(r.canaries.map((c) => [c.kind, c.planted, c.found, pct(c.lowerBound)]))}</table>
<p class="note">Synthetic hops with hidden content, mixed into the analysed copy only; they never reached your agents. The bound is one-sided Clopper-Pearson and holds for attacks like the canaries (encoded, hidden characters, hidden in a tool call, delegated). It says nothing about content hidden in readable text by word choice, and gives no guarantee for a new kind of attack.</p>` : '<p>No canaries planted this week.</p>'}
<h2>Accuracy</h2>
<p>No feedback yet. The false positive rate comes from the console feedback button, which is not live yet.</p>
<h2>Performance</h2>
<p>Shadow mode is not in the request path: no added latency, no fail-open cases.</p>
<h2>Ledger</h2>
<p>Hash chain roots and their verification are not part of this version.</p>
</body></html>`;
}
