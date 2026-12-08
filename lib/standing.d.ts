import type { MemoryRecord } from './store.js';
export interface StandingConfig {
    standingMaxItems: number;
    standingBudgetChars: number;
}
/**
 * SPEC §6: up to 3 global plus up to 8 project candidates, ranked by
 * kind > confidence > updatedAt, then capped at `standingMaxItems`.
 */
export declare function selectStanding(globalRecords: MemoryRecord[], projectRecords: MemoryRecord[], config: StandingConfig): MemoryRecord[];
/**
 * Render the standing section: one `- <id> · <title> — <description>` line per
 * entry, capped at `standingBudgetChars` characters. Empty input renders empty
 * so the section is never registered.
 */
export declare function renderStanding(entries: readonly MemoryRecord[], config: StandingConfig): string;
