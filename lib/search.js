const RAW_WORD = /[A-Za-z0-9_]+/g;
const LATIN_WORD = /^[a-z0-9_]+$/;
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;
/**
 * Split camelCase / PascalCase / snake_case identifiers into extra lowercase
 * sub-tokens while preserving the full identifier token first.
 */
function splitIdentifierParts(raw) {
    const full = raw.toLowerCase();
    const out = [full];
    const spaced = raw
        .replace(/_/g, ' ')
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
    for (const part of spaced.split(/\s+/)) {
        const lower = part.toLowerCase();
        if (lower.length > 0 && lower !== full && !out.includes(lower)) {
            out.push(lower);
        }
    }
    return out;
}
/**
 * Tokenize for lexical recall: latin/digit runs stay whole (plus camelCase and
 * snake_case sub-tokens), CJK runs break into overlapping bigrams (single-char
 * runs stay whole). No network, no embeddings.
 */
export function tokenize(text) {
    const normalized = text.normalize('NFKC');
    const tokens = [];
    for (const match of normalized.matchAll(RAW_WORD)) {
        tokens.push(...splitIdentifierParts(match[0]));
    }
    const lower = normalized.toLowerCase();
    let run = '';
    const flush = () => {
        if (run.length === 1)
            tokens.push(run);
        for (let i = 0; i + 1 < run.length; i += 1)
            tokens.push(run.slice(i, i + 2));
        run = '';
    };
    for (const char of lower) {
        if (CJK.test(char))
            run += char;
        else
            flush();
    }
    flush();
    return tokens.filter((token) => token.length > 0);
}
/**
 * Count exact token hits (weight 1) plus Latin prefix hits (weight 0.5 for
 * terms >= 3 chars when not already matched exactly).
 */
function matchField(haystack, wanted, latinWanted) {
    let score = 0;
    const matchedTerms = new Set();
    for (const token of haystack) {
        if (wanted.has(token)) {
            score += 1;
            matchedTerms.add(token);
            continue;
        }
        if (latinWanted.length > 0 && token.length >= 4 && LATIN_WORD.test(token)) {
            for (const q of latinWanted) {
                if (token.startsWith(q)) {
                    score += 0.5;
                    matchedTerms.add(q);
                    break;
                }
            }
        }
    }
    return { score, matchedTerms };
}
/**
 * Rank by title x3, tags x2, description x2, body x1, plus a multi-term query
 * coverage bonus when >= 2 distinct query tokens match. Ties prefer recency.
 */
export function rank(query, records, limit) {
    const wanted = new Set(tokenize(query));
    if (wanted.size === 0)
        return [];
    const latinWanted = [...wanted].filter((t) => t.length >= 3 && LATIN_WORD.test(t));
    const scored = [];
    for (const record of records) {
        const titleMatch = matchField(tokenize(record.title), wanted, latinWanted);
        const tagMatch = matchField(tokenize(record.tags.join(' ')), wanted, latinWanted);
        // A description derived from the body is the same text as body line 1; counting
        // it separately would silently weight that line x3. Only explicit descriptions
        // get the extra x2.
        const description = record.descriptionDerived === true ? '' : (record.description ?? '');
        const descriptionMatch = matchField(tokenize(description), wanted, latinWanted);
        const bodyMatch = matchField(tokenize(record.body), wanted, latinWanted);
        let score = titleMatch.score * 3 +
            tagMatch.score * 2 +
            descriptionMatch.score * 2 +
            bodyMatch.score;
        if (score === 0)
            continue;
        if (wanted.size >= 2) {
            const covered = new Set([
                ...titleMatch.matchedTerms,
                ...tagMatch.matchedTerms,
                ...descriptionMatch.matchedTerms,
                ...bodyMatch.matchedTerms,
            ]);
            if (covered.size >= 2) {
                score += covered.size * 2;
            }
        }
        scored.push({
            id: record.id,
            title: record.title,
            scope: record.scope,
            tags: record.tags,
            updatedAt: record.updatedAt,
            score,
            snippet: snippet(record.body, wanted),
        });
    }
    scored.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
    return scored.slice(0, limit);
}
/** Extract a 200-char window centered around the first matched query token in `body`. */
function snippet(body, wanted) {
    const flat = body.replace(/\s+/g, ' ').trim();
    if (flat.length <= 200)
        return flat;
    const lower = flat.normalize('NFKC').toLowerCase();
    let bestIndex = -1;
    for (const term of wanted) {
        const idx = lower.indexOf(term);
        if (idx >= 0 && (bestIndex === -1 || idx < bestIndex)) {
            bestIndex = idx;
        }
    }
    if (bestIndex < 0) {
        return `${flat.slice(0, 200)}…`;
    }
    const start = Math.max(0, bestIndex - 60);
    const end = Math.min(flat.length, start + 200);
    return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}
