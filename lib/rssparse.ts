import axios from 'axios'
import Parser from 'rss-parser'
import { MongoBulkWriteError, type AnyBulkWriteOperation } from 'mongodb'
import { getDb } from "@/lib/mongodb"

const FEED_URL = "https://feeds.feedburner.com/gadgets360-latest"

// Shape of an `ainews` document (and the article fields of a `news` document).
export type item = {
    content: string,
    title: string,
    pubdate: Date,
    guid: string,
    link?: string
}

// A raw feed article in `news`, waiting for (or done with) summarization.
export type NewsDoc = item & {
    summarized: boolean,
    // Only failures caused by the article itself (blocked or unusable model
    // output) count here; quota and network errors don't.
    summaryAttempts: number,
    summaryError?: string
}

export type IngestResult = {
    fetched: number,
    ingested: number
}

// New articles stored per run, newest first.
const INGEST_LIMIT = 15

const parser = new Parser()

// Stores the newest feed articles that aren't in `news` yet, up to INGEST_LIMIT.
export async function ParseRss(): Promise<IngestResult> {
    const res = await axios.get<string>(FEED_URL, { timeout: 15_000, responseType: "text" })
    const feed = await parser.parseString(res.data)
    const candidates = feed.items.flatMap(toNewsDoc)
    const coll = (await getDb()).collection<NewsDoc>("news")

    const known = new Set((await coll.find(
        { guid: { $in: candidates.map((doc) => doc.guid) } },
        { projection: { guid: 1, _id: 0 } }
    ).toArray()).map((doc) => doc.guid))
    const docs = candidates
        .filter((doc) => !known.has(doc.guid))
        .sort((a, b) => b.pubdate.getTime() - a.pubdate.getTime())
        .slice(0, INGEST_LIMIT)
    if (docs.length === 0) return { fetched: feed.items.length, ingested: 0 }

    // Upsert on guid so a concurrent run can't insert a duplicate between the
    // check above and this write.
    const ops: AnyBulkWriteOperation<NewsDoc>[] = docs.map((doc) => ({
        updateOne: { filter: { guid: doc.guid }, update: { $setOnInsert: doc }, upsert: true }
    }))
    try {
        const result = await coll.bulkWrite(ops, { ordered: false })
        return { fetched: feed.items.length, ingested: result.upsertedCount }
    } catch (err) {
        // Losing an upsert race to another run hits the unique index; that
        // article is stored either way.
        if (err instanceof MongoBulkWriteError && [err.writeErrors].flat().every((e) => e.code === 11000)) {
            return { fetched: feed.items.length, ingested: err.result.upsertedCount }
        }
        throw err
    }
}

function toNewsDoc(e: Parser.Item): NewsDoc[] {
    const guid = (e.guid || e.link)?.trim()
    const title = e.title?.trim()
    if (!guid || !title) return []

    const pubdate = new Date(e.isoDate ?? e.pubDate ?? "")
    const link = e.link?.trim() || (/^https?:\/\//.test(guid) ? guid : undefined)
    return [{
        guid,
        title,
        content: (e.content ?? e.contentSnippet ?? "").trim(),
        pubdate: Number.isNaN(pubdate.getTime()) ? new Date() : pubdate,
        ...(link ? { link } : {}),
        summarized: false,
        summaryAttempts: 0
    }]
}
