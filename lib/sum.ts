import { ApiError } from "@google/genai"
import type { Filter } from "mongodb"
import { getDb } from "@/lib/mongodb"
import { InvalidSummaryError, Summer } from "@/lib/ai"
import type { item, NewsDoc } from "@/lib/rssparse"

// An article whose model output was unusable this many times is no longer
// picked, so one bad article can't take a batch slot every day.
export const MAX_SUMMARY_ATTEMPTS = 3

// The feed brings about 30 articles a day; a few more per run works down the backlog.
const DEFAULT_BATCH_SIZE = 40
// Calls took 25-35s each in testing, so throughput comes from running several
// at once; at that latency 5 in flight is still only about 10 requests a minute.
const DEFAULT_CONCURRENCY = 5
// Upper bound for one article, including the SDK's retries.
const ITEM_TIMEOUT_MS = 120_000
// Don't start another article with less time than this before the deadline.
const MIN_ITEM_TIME_MS = 45_000
const MAX_REPORTED_ERRORS = 10

export type SummarizeResult = {
    attempted: number,
    summarized: number,
    failed: number,
    // Articles still waiting for a summary.
    backlog: number,
    // Articles skipped after MAX_SUMMARY_ATTEMPTS unusable outputs.
    gaveUp: number,
    stoppedEarly?: "rate_limited" | "error" | "time_budget",
    errors: string[]
}

const PENDING: Filter<NewsDoc> = { summarized: false, summaryAttempts: { $lt: MAX_SUMMARY_ATTEMPTS } }

// Summarizes the newest pending articles into `ainews` until the batch is done,
// `deadline` (epoch ms) is near, or Gemini or the database starts failing.
export async function AiSum({ deadline }: { deadline: number }): Promise<SummarizeResult> {
    const db = await getDb()
    const news = db.collection<NewsDoc>("news")
    const ainews = db.collection<item>("ainews")

    const queue = await news.find(PENDING, {
        sort: { pubdate: -1 },
        limit: envInt("SUMMARY_BATCH_SIZE", DEFAULT_BATCH_SIZE),
        projection: { _id: 1, guid: 1, title: 1, content: 1, pubdate: 1, link: 1 }
    }).toArray()

    let summarized = 0
    let failed = 0
    let stoppedEarly: SummarizeResult["stoppedEarly"]
    const errors: string[] = []
    const report = (guid: string, err: unknown) => {
        console.error(`summarize failed for ${guid}:`, err)
        // Concurrent calls tend to fail the same way; report each cause once.
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 300)
        if (errors.length < MAX_REPORTED_ERRORS && !errors.some((e) => e.endsWith(message))) {
            errors.push(`${guid}: ${message}`)
        }
    }

    // Each worker takes the next article off the shared queue, so one failure
    // only costs that article.
    async function worker() {
        while (!stoppedEarly) {
            const remaining = deadline - Date.now()
            const article = remaining >= MIN_ITEM_TIME_MS ? queue.shift() : undefined
            if (!article) {
                if (queue.length > 0) stoppedEarly ??= "time_budget"
                return
            }
            try {
                const summary = await Summer(article, AbortSignal.timeout(Math.min(ITEM_TIMEOUT_MS, remaining)))
                // $setOnInsert: if another run got here first, keep its summary.
                await ainews.updateOne(
                    { guid: article.guid },
                    {
                        $setOnInsert: {
                            ...summary,
                            guid: article.guid,
                            pubdate: article.pubdate,
                            ...(article.link ? { link: article.link } : {})
                        }
                    },
                    { upsert: true }
                )
                await news.updateOne({ _id: article._id }, { $set: { summarized: true }, $unset: { summaryError: "" } })
                summarized++
            } catch (err) {
                if (deadline - Date.now() < MIN_ITEM_TIME_MS && isAbort(err)) {
                    // Cut off by the deadline rather than failed; it stays pending.
                    stoppedEarly ??= "time_budget"
                    return
                }
                failed++
                report(article.guid, err)
                if (err instanceof InvalidSummaryError) {
                    await news.updateOne(
                        { _id: article._id },
                        { $set: { summaryError: err.message.slice(0, 500) }, $inc: { summaryAttempts: 1 } }
                    ).catch((dbErr) => {
                        report(article.guid, dbErr)
                        stoppedEarly ??= "error"
                    })
                } else {
                    // Quota, auth, network or database trouble would hit every
                    // remaining article too; leave them for the next run.
                    stoppedEarly ??= err instanceof ApiError && err.status === 429 ? "rate_limited" : "error"
                }
            }
        }
    }

    const concurrency = Math.min(envInt("SUMMARY_CONCURRENCY", DEFAULT_CONCURRENCY), queue.length)
    await Promise.all(Array.from({ length: concurrency }, () => worker()))

    const [backlog, gaveUp] = await Promise.all([
        news.countDocuments(PENDING),
        news.countDocuments({ summarized: false, summaryAttempts: { $gte: MAX_SUMMARY_ATTEMPTS } })
    ])
    return { attempted: summarized + failed, summarized, failed, backlog, gaveUp, stoppedEarly, errors }
}

function isAbort(err: unknown): boolean {
    return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")
}

function envInt(name: string, fallback: number): number {
    const n = Number.parseInt(process.env[name] ?? "", 10)
    return Number.isFinite(n) && n > 0 ? n : fallback
}
