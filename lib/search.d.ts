import type { MemoryRecord } from './store.js';
export interface Hit {
    id: string;
    title: string;
    scope: string;
    tags: string[];
    updatedAt: string;
    score: number;
    snippet: string;
}
/**
 * Tokenize for lexical recall: latin/digit runs stay whole (plus camelCase and
 * snake_case sub-tokens), CJK runs break into overlapping bigrams (single-char
 * runs stay whole). No network, no embeddings.
 */
export declare function tokenize(text: string): string[];
/**
 * Rank by title x3, tags x2, description x2, body x1, plus a multi-term query
 * coverage bonus when >= 2 distinct query tokens match. Ties prefer recency.
 */
export declare function rank(query: string, records: MemoryRecord[], limit: number): Hit[];
