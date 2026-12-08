import type { MemoryRecord, MemoryStore } from './store.js';
export interface ToolDeps {
    store: MemoryStore;
    /** Resolve the calling agent's working directory; undefined when it cannot be resolved. */
    resolveCwd: (exec: {
        agent?: unknown;
        signal?: AbortSignal;
    }) => Promise<string | undefined>;
    allowGlobalScope: boolean;
    /** Default hit/entry cap for memory_search and memory_list; independent of the standing section. */
    defaultLimit: number;
}
/** Title-token Jaccard overlap at or above this value is reported as a near-duplicate. */
export declare const TITLE_OVERLAP_THRESHOLD = 0.6;
/** Jaccard overlap of two titles' lexical tokens (latin words + CJK bigrams). */
export declare function titleOverlap(a: string, b: string): number;
/** Save-time advisory warnings; never blocks the write (SPEC §7). */
export declare function duplicateWarnings(title: string, records: readonly MemoryRecord[]): string[];
/**
 * Build the model-facing tools. Kept as a factory so the plugin entry owns
 * configuration and this module stays unit-testable without a Cordis context.
 * `get`/`update`/`forget`/`save` all resolve the caller's cwd first: per
 * SPEC §1 the store then only ever sees `global` plus that one project directory.
 */
export declare function createMemoryTools(deps: ToolDeps): import("@deepseek-ai/dsh-tools").ToolDefinition[];
