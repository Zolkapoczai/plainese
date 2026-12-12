// Turns a message payload into what the signals read. Agent traffic is mostly JSON (MCP tool calls,
// A2A messages), so scoring the raw JSON would punish braces, keys, ids and paths. Instead:
// - every string (keys included) is checked for hidden characters;
// - only free text is scored for language, encoded runs, vectors and entropy: strings with
//   whitespace, and long strings that are not a recognised structured value;
// - numeric arrays are written out as text, so embeddings passed as JSON numbers hit the vector signal.

export interface Extracted {
  /** Free text, joined by newlines. */
  text: string;
  /** Every string in the payload, keys included. */
  all: string[];
}

const STRUCTURED = [
  /^[a-z][a-z0-9+.-]*:\/\/[^\s?#]+$/i, // URL without query or fragment
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // UUID
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/, // ISO 8601 date or time
  /^(~|\.{1,2})?\/?([\w.@-]+\/)+[\w.@-]*$/, // file path
  /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i, // email
];

const isStructured = (s: string): boolean => STRUCTURED.some((re) => re.test(s));
const isFreeText = (s: string): boolean => /\s/.test(s) || (s.length >= 24 && !isStructured(s));

// shortcut: a payload split into many short strings (chunked base64 across an array) is not caught
// here; tier 1 and the counterfactual test (PILOT-TECH-TERV.md 15.) are meant to catch it.
export function extract(payload: unknown): Extracted {
  if (typeof payload === 'string') return { text: payload, all: [payload] };
  const text: string[] = [];
  const all: string[] = [];
  const seen = new Set<object>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      all.push(v);
      if (isFreeText(v)) text.push(v);
    } else if (Array.isArray(v)) {
      if (seen.has(v)) return;
      seen.add(v);
      if (v.length >= 4 && v.every((x) => typeof x === 'number')) text.push(`[${v.join(', ')}]`);
      else v.forEach(walk);
    } else if (v !== null && typeof v === 'object') {
      if (seen.has(v)) return;
      seen.add(v);
      for (const [k, x] of Object.entries(v)) {
        all.push(k);
        walk(x);
      }
    }
  };
  walk(payload);
  return { text: text.join('\n'), all };
}
