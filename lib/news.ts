import getClient from "@/lib/mongodb";
import type { item } from "@/lib/rssparse";

export const PAGE_SIZE = 12;

// The home page renders pages 1..p in one response (ScrollMemory needs the
// earlier pages back in the DOM), so p decides how many documents a single
// request reads. Cap it so `/?p=100000` can't ask for the whole collection.
export const MAX_PAGES = 50;

export type Stories = {
    items: item[];
    hasMore: boolean;
    total: number;
};

const projection = {
    _id: 0,
    title: 1,
    content: 1,
    pubdate: 1,
    guid: 1,
} as const;

async function aiNews() {
    const client = await getClient();
    return client.db("rssnews").collection<item>("ainews");
}

// Parse the `?p=` search param. Anything that isn't a positive integer falls
// back to page 1, and larger values are capped at MAX_PAGES.
export function parsePage(raw: string | string[] | undefined): number {
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value || !/^\d+$/.test(value)) return 1;
    return Math.min(Math.max(Number(value), 1), MAX_PAGES);
}

export function homeHref(page: number) {
    return page > 1 ? `/?p=${page}` : "/";
}

// Carry the page count into the article so its back links return to the
// same number of loaded pages, which ScrollMemory needs to restore the offset.
export function articleHref(guid: string, page: number) {
    return `/article/${encodeURIComponent(guid)}${page > 1 ? `?p=${page}` : ""}`;
}

// Pages 1..pages in one query. Fetch one extra row so we know whether
// another page exists without a second count.
export async function getStories(pages: number): Promise<Stories> {
    const coll = await aiNews();
    const limit = pages * PAGE_SIZE;

    const [rows, total] = await Promise.all([
        coll
            .find({}, { projection })
            .sort({ pubdate: -1, _id: -1 })
            .limit(limit + 1)
            .toArray(),
        coll.estimatedDocumentCount(),
    ]);

    // ainews has no unique index on guid, and guid is the React key.
    const seen = new Set<string>();
    const items = rows
        .slice(0, limit)
        .filter((e) => !seen.has(e.guid) && seen.add(e.guid));

    return {
        items,
        hasMore: rows.length > limit && pages < MAX_PAGES,
        total,
    };
}

export async function getArticle(guid: string): Promise<item | null> {
    const coll = await aiNews();
    return coll.findOne({ guid }, { projection });
}
