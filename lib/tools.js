import { defineTool } from '@deepseek-ai/dsh-tools';
import { deriveDescription } from './store.js';
import { rank, tokenize } from './search.js';
const text = (value) => [{ type: 'text', text: value }];
const SAVE_SCOPES = ['project', 'global'];
const SAVE_SCOPES_PROJECT_ONLY = ['project'];
const LIST_SCOPES = ['both', 'project', 'global'];
const CONFIDENCE = ['low', 'medium', 'high'];
const KINDS = ['user', 'feedback', 'project', 'reference'];
/** Title-token Jaccard overlap at or above this value is reported as a near-duplicate. */
export const TITLE_OVERLAP_THRESHOLD = 0.6;
/** Jaccard overlap of two titles' lexical tokens (latin words + CJK bigrams). */
export function titleOverlap(a, b) {
    const left = new Set(tokenize(a));
    const right = new Set(tokenize(b));
    if (left.size === 0 || right.size === 0)
        return 0;
    let shared = 0;
    for (const token of left)
        if (right.has(token))
            shared += 1;
    return shared / (left.size + right.size - shared);
}
/** Save-time advisory warnings; never blocks the write (SPEC §7). */
export function duplicateWarnings(title, records) {
    const warnings = [];
    for (const record of records) {
        const overlap = titleOverlap(title, record.title);
        if (overlap < TITLE_OVERLAP_THRESHOLD)
            continue;
        warnings.push(`near-duplicate of ${record.id} "${record.title}" (title token overlap ${Math.round(overlap * 100)}%); call memory_update to merge instead of keeping two records.`);
    }
    return warnings;
}
function describe(record) {
    const tags = record.tags.length > 0 ? ` [${record.tags.join(', ')}]` : '';
    const description = record.description ?? deriveDescription(record.body);
    const summary = description.length > 0 ? ` — ${description}` : '';
    return `- ${record.id} · ${record.title} (${record.kind})${tags}${summary} · ${record.scope}, ${record.updatedAt.slice(0, 10)}`;
}
const renderWarnings = (warnings) => warnings.length === 0 ? '' : `\nWarnings:\n${warnings.map((warning) => `- ${warning}`).join('\n')}`;
/**
 * Build the model-facing tools. Kept as a factory so the plugin entry owns
 * configuration and this module stays unit-testable without a Cordis context.
 * `get`/`update`/`forget`/`save` all resolve the caller's cwd first: per
 * SPEC §1 the store then only ever sees `global` plus that one project directory.
 */
export function createMemoryTools(deps) {
    const { store } = deps;
    const save = defineTool({
        name: 'memory_save',
        description: 'Store one durable memory that must survive across sessions. Use for stable preferences, project decisions, environment facts and recurring pitfalls. ' +
            'Default scope is `project` (this working directory only); use `global` only for facts true everywhere. Never store credentials.',
        parameters: {
            title: { type: 'string', required: true, description: 'One-line title, at most 80 characters.' },
            body: { type: 'string', required: true, description: 'Markdown body: the fact, why it matters, and how to apply it.' },
            kind: {
                type: 'string',
                enum: KINDS,
                description: 'user | feedback | project | reference; default `project`. Use `user` for preferences, `feedback` for corrections and habits.',
            },
            description: { type: 'string', description: 'Optional one-line summary (<= 160 characters) shown in the index and standing section.' },
            scope: {
                type: 'string',
                enum: deps.allowGlobalScope ? SAVE_SCOPES : SAVE_SCOPES_PROJECT_ONLY,
                description: '`project` = only this working directory; `global` = every workspace.',
            },
            tags: { type: 'array', items: { type: 'string' }, description: 'Optional retrieval tags.' },
            confidence: { type: 'string', enum: CONFIDENCE, description: 'How sure the fact still holds.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    id: { type: 'string', required: true },
                    path: { type: 'string', required: true },
                    scope: { type: 'string', required: true },
                    warnings: { type: 'array', required: true, items: { type: 'string' } },
                },
            },
            render: (_args, value) => text(`Saved memory ${value.id} (${value.scope}) to ${value.path}.${renderWarnings(value.warnings)}`),
        },
        async execute(args, exec) {
            const cwd = await deps.resolveCwd(exec);
            const scope = args.scope ?? 'project';
            if (scope === 'project' && cwd === undefined)
                throw new Error('memory_save: cannot resolve the working directory');
            const warnings = duplicateWarnings(args.title, await store.list(scope, cwd));
            const record = await store.save({
                title: args.title,
                body: args.body,
                scope,
                ...(args.kind === undefined ? {} : { kind: args.kind }),
                ...(args.description === undefined ? {} : { description: args.description }),
                ...(cwd === undefined ? {} : { projectPath: cwd }),
                ...(args.tags === undefined ? {} : { tags: args.tags }),
                ...(args.confidence === undefined ? {} : { confidence: args.confidence }),
            });
            return { id: record.id, path: record.path, scope: record.scope, warnings };
        },
    });
    const update = defineTool({
        name: 'memory_update',
        description: 'Update one existing memory by id instead of saving a duplicate. Changes any of title, body, description, kind, tags, confidence in place; ' +
            'keeps the id and createdAt and refreshes updatedAt. A title change renames the file. Visibility is the same as memory_get.',
        parameters: {
            id: { type: 'string', required: true, description: 'Exact memory id returned by `memory_search` or `memory_list`.' },
            title: { type: 'string', description: 'New one-line title, at most 80 characters.' },
            body: { type: 'string', description: 'New Markdown body.' },
            description: { type: 'string', description: 'New one-line summary (<= 160 characters); an empty string clears it.' },
            kind: { type: 'string', enum: KINDS, description: 'New kind.' },
            tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tag list.' },
            confidence: { type: 'string', enum: CONFIDENCE, description: 'New confidence.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    id: { type: 'string', required: true },
                    path: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    kind: { type: 'string', required: true },
                    updatedAt: { type: 'string', required: true },
                },
            },
            render: (_args, value) => text(`Updated memory ${value.id} (${value.kind}) at ${value.path}.`),
        },
        async execute(args, exec) {
            const patch = [args.title, args.body, args.description, args.kind, args.tags, args.confidence];
            if (patch.every((value) => value === undefined)) {
                throw new Error('memory_update: provide at least one of title, body, description, kind, tags or confidence');
            }
            const cwd = await deps.resolveCwd(exec);
            const record = await store.update(args.id, {
                ...(args.title === undefined ? {} : { title: args.title }),
                ...(args.body === undefined ? {} : { body: args.body }),
                ...(args.description === undefined ? {} : { description: args.description }),
                ...(args.kind === undefined ? {} : { kind: args.kind }),
                ...(args.tags === undefined ? {} : { tags: args.tags }),
                ...(args.confidence === undefined ? {} : { confidence: args.confidence }),
            }, cwd);
            return { id: record.id, path: record.path, title: record.title, kind: record.kind, updatedAt: record.updatedAt };
        },
    });
    const search = defineTool({
        name: 'memory_search',
        description: 'Search durable memory by keywords. Searches global memory plus the current working directory by default. ' +
            'Returns titles and snippets only — call `memory_get` for the full text of a hit.',
        parameters: {
            query: { type: 'string', required: true, description: 'Keywords; CJK is matched as bigrams, latin as words.' },
            scope: { type: 'string', enum: LIST_SCOPES, description: 'Default `both`: global + current working directory.' },
            kind: { type: 'string', enum: KINDS, description: 'Optional kind filter.' },
            limit: { type: 'integer', description: `Max hits (default ${deps.defaultLimit}).` },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    hits: {
                        type: 'array',
                        required: true,
                        items: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                id: { type: 'string', required: true },
                                title: { type: 'string', required: true },
                                scope: { type: 'string', required: true },
                                snippet: { type: 'string', required: true },
                            },
                        },
                    },
                },
            },
            render: (_args, value) => text(value.hits.length === 0
                ? 'No memory matched.'
                : value.hits.map((hit, index) => `${index + 1}. ${hit.id} · ${hit.title} (${hit.scope})\n   ${hit.snippet}`).join('\n')),
        },
        async execute(args, exec) {
            const cwd = await deps.resolveCwd(exec);
            const records = (await store.list(args.scope ?? 'both', cwd)).filter((record) => args.kind === undefined || record.kind === args.kind);
            const hits = rank(args.query, records, Math.min(args.limit ?? deps.defaultLimit, 50));
            return { hits: hits.map(({ id, title, scope, snippet }) => ({ id, title, scope, snippet })) };
        },
    });
    const get = defineTool({
        name: 'memory_get',
        description: 'Read the full text of one memory by id. Only global memory and this working directory\'s memory are visible.',
        parameters: {
            id: { type: 'string', required: true, description: 'Exact memory id returned by `memory_search` or `memory_list`.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    id: { type: 'string', required: true },
                    title: { type: 'string', required: true },
                    body: { type: 'string', required: true },
                },
            },
            render: (_args, value) => text(`# ${value.title}\n\n${value.body}`),
        },
        async execute(args, exec) {
            const cwd = await deps.resolveCwd(exec);
            const record = await store.get(args.id, cwd);
            return { id: record.id, title: record.title, body: record.body };
        },
    });
    const list = defineTool({
        name: 'memory_list',
        description: 'List memory titles (with ids and one-line descriptions) for the current working directory and global memory, without reading full bodies.',
        parameters: {
            scope: { type: 'string', enum: LIST_SCOPES, description: 'Default `both`.' },
            kind: { type: 'string', enum: KINDS, description: 'Optional kind filter.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: { entries: { type: 'array', required: true, items: { type: 'string' } } },
            },
            render: (_args, value) => text(value.entries.length === 0 ? 'No memory yet.' : value.entries.join('\n')),
        },
        async execute(args, exec) {
            const cwd = await deps.resolveCwd(exec);
            const records = (await store.list(args.scope ?? 'both', cwd)).filter((record) => args.kind === undefined || record.kind === args.kind);
            return { entries: records.map((record) => describe(record)) };
        },
    });
    const forget = defineTool({
        name: 'memory_forget',
        description: 'Archive one memory so it stops being returned. Archiving is reversible: the Markdown file moves to `.archive/`.',
        parameters: {
            id: { type: 'string', required: true, description: 'Exact memory id.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: { archivedPath: { type: 'string', required: true } },
            },
            render: (_args, value) => text(`Archived to ${value.archivedPath}`),
        },
        async execute(args, exec) {
            const cwd = await deps.resolveCwd(exec);
            return { archivedPath: await store.forget(args.id, cwd) };
        },
    });
    return [save, update, search, get, list, forget];
}
