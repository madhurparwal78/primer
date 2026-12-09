/** A URL from the database or an outside source, usable as an href only when it is http(s). */
export const httpHref = (u: string | null | undefined) => (u && /^https?:\/\//i.test(u) ? u : undefined);
