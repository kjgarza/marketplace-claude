// verdicts.ts — the verdicts a human may set (CLI and board). `review`/`filtered` are omitted on
// purpose: they are buckets the scraper assigns, not decisions.
export const ALLOWED_VERDICTS = [
  'accepted', 'rejected', 'snoozed', 'contacted',
  'viewing', 'applied', 'offer', 'dead',
  'pending', 'block',
] as const;
