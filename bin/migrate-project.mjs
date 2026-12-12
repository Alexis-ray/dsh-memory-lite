#!/usr/bin/env node
import { MemoryStore } from '../lib/store.js';

function usage() {
  console.log(`Usage:
  node bin/migrate-project.mjs --list [--vault <path>]
  node bin/migrate-project.mjs --from <old-cwd> --to <new-cwd> [--keep-source] [--vault <path>]`);
}

function parseArgs(argv) {
  const out = { list: false, keepSource: false, from: '', to: '', vault: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--list') out.list = true;
    else if (a === '--keep-source') out.keepSource = true;
    else if (a === '--from') out.from = argv[++i] ?? '';
    else if (a === '--to') out.to = argv[++i] ?? '';
    else if (a === '--vault') out.vault = argv[++i] ?? '';
    else if (a === '-h' || a === '--help') {
      usage();
      process.exit(0);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const store = new MemoryStore({ vaultPath: args.vault || MemoryStore.defaultVaultPath() });

if (args.list) {
  const projects = await store.listProjects();
  if (projects.length === 0) {
    console.log('No project vaults found.');
  } else {
    for (const p of projects) {
      console.log(`${p.key}  (${p.count} memories)  ${p.path ?? p.name ?? '(unknown)'}`);
    }
  }
  process.exit(0);
}

if (!args.from || !args.to) {
  usage();
  process.exit(2);
}

const res = await store.migrateProject(args.from, args.to, { keepSource: args.keepSource });
console.log(
  `Migrated ${res.migrated} memory(ies) (${res.skipped} skipped) from ${res.fromKey} -> ${res.toKey}${args.keepSource ? ' (kept source)' : ''}.`,
);
