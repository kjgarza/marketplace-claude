#!/usr/bin/env bun
// contact.ts — messages to landlords: which are missing, saving a draft, recording that one was sent.
// It never sends anything.
//
// Usage:
//   bun scripts/contact.ts todo                          # flats that need a message written, as JSON
//   bun scripts/contact.ts draft --id 12 --file <path>   # save a draft; the board shows it
//   bun scripts/contact.ts sent --id 12                  # the user sent it: contacted, or nudged
import { readFileSync } from "node:fs";
import { getByVerdicts, getListing, recordSent, saveDraft } from "./db.ts";
import { loadConfig } from "./config.ts";
import { byUrgency, needsDraft, SHORTLIST } from "./next-step.ts";
import { rankListings } from "./queue.ts";
import type { PluginConfig } from "./types.ts";

// Each draft is one agent call; five is about what one sitting of contacting covers.
const MAX_TODO = 5;

export function draftTodo(cfg: PluginConfig, now: Date = new Date()) {
  const rows = getByVerdicts(SHORTLIST);
  const fit = new Map(rankListings(rows, cfg, now).map((r) => [r.id, r.fit.score]));
  const todo = rows
    .map((l) => ({ l, next: needsDraft(l, cfg, now) }))
    .filter((x): x is { l: (typeof rows)[number]; next: NonNullable<typeof x.next> } => x.next !== null)
    .map(({ l, next }) => ({
      id: l.id!, verdict: l.verdict, mode: next.message, next,
      // For a nudge: the day the first message or the application went out.
      since: next.message === "nudge" ? l.verdict_at?.slice(0, 10) ?? null : null,
    }))
    .sort((a, b) => (fit.get(b.id) ?? 0) - (fit.get(a.id) ?? 0))
    .sort(byUrgency);
  return { count: todo.length, todo: todo.slice(0, MAX_TODO).map(({ next: _next, ...t }) => t) };
}

function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  const arg = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 && rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[i + 1] : null;
  };
  if (command === "todo") {
    console.log(JSON.stringify(draftTodo(loadConfig()), null, 1));
    return;
  }
  const id = Number(arg("id"));
  if (!Number.isInteger(id) || !getListing(id)) throw new Error(`No listing with id ${arg("id")}`);
  if (command === "draft") {
    const file = arg("file");
    if (!file) throw new Error("draft needs --file <path>");
    saveDraft(id, readFileSync(file, "utf8"));
    console.log(JSON.stringify({ id, draft: "saved" }));
  } else if (command === "sent") {
    console.log(JSON.stringify({ id, recorded: recordSent(id) }));
  } else {
    throw new Error("Usage: contact.ts todo | draft --id <n> --file <path> | sent --id <n>");
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
