// Next's searchParams gives a plain string for one occurrence of a query key
// and a string[] once it's repeated (?x=a&x=b) — this normalizes either shape
// (or its absence) to a single array, for the multi-select filter dropdowns
// that submit their checked values as repeated params under one name.
export function paramList(value: string | string[] | undefined): string[] {
  return (Array.isArray(value) ? value : value ? [value] : []).filter(Boolean);
}

/** The inverse of paramList — appends one entry per value under the same key, for building a link/query string back out. */
export function appendParamList(params: URLSearchParams, name: string, values: string[]): void {
  for (const value of values) params.append(name, value);
}
