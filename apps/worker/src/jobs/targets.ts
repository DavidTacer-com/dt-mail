import type { ImapFlow } from "imapflow";

// TASK-012c: the folders a mail job wrote messages into (APPEND of a draft or a Sent copy, the target of a MOVE or
// COPY), so the job runner can bring exactly those folders up to date right after the job, under the same mailbox
// lock, instead of waiting for the next poll (2 min) or folder discovery (10 min) of the sync runner.

/** What a job changed on the server, by folder path as the job passed it (from the folder table or the server's LIST/CREATE). */
export interface WriteTargets {
  /** Folders messages were written into or removed from (APPEND, MOVE/COPY target, UID EXPUNGE / `messageDelete`). */
  paths: Set<string>;
  /** Folders the job created (CREATE answered OK, not ALREADYEXISTS). */
  created: Set<string>;
}

const recorded = new WeakMap<ImapFlow, WriteTargets>();

/** A folder a job created with a command of its own (CREATE with USE, ADR-044), not through `mailboxCreate`. */
export function noteCreatedFolder(client: ImapFlow, path: string): void {
  recorded.get(client)?.created.add(path);
}

/**
 * Records, on this client instance only, every folder a successful `append`, `messageMove`, `messageCopy` or
 * `messageDelete` changed, and folders `mailboxCreate` created. A refused command (`false`) or a throw records nothing; a path given as an array (joined with the server's
 * delimiter by imapflow) is not recorded — no job passes one. Every job of the runner goes through it, so a new
 * write path of a job is covered without changes here.
 */
export function recordWriteTargets(client: ImapFlow): WriteTargets {
  const targets: WriteTargets = { paths: new Set(), created: new Set() };
  recorded.set(client, targets);
  const append = client.append.bind(client);
  const move = client.messageMove.bind(client);
  const copy = client.messageCopy.bind(client);
  const remove = client.messageDelete.bind(client);
  const create = client.mailboxCreate.bind(client);
  client.append = async (path, ...rest) => {
    const r = await append(path, ...rest);
    if (r && typeof path === "string") targets.paths.add(path);
    return r;
  };
  // Without MOVE, imapflow's own messageMove calls messageCopy with a path it normalised (namespace prefix): that
  // spelling could differ from `folders.path`. moves.ts never calls messageMove without MOVE (it copies itself).
  client.messageMove = async (range, destination, ...rest) => {
    const r = await move(range, destination, ...rest);
    if (r && typeof destination === "string") targets.paths.add(destination);
    return r;
  };
  client.messageCopy = async (range, destination, ...rest) => {
    const r = await copy(range, destination, ...rest);
    if (r && typeof destination === "string") targets.paths.add(destination);
    return r;
  };
  // A removal acts on the selected folder (a deleted or sent draft's copy must leave the Drafts view as fast).
  client.messageDelete = async (...args) => {
    const selected = client.mailbox ? client.mailbox.path : null;
    const r = await remove(...args);
    if (r && selected) targets.paths.add(selected);
    return r;
  };
  client.mailboxCreate = async (path) => {
    const r = await create(path);
    if (r?.created) targets.created.add(r.path);
    return r;
  };
  return targets;
}
