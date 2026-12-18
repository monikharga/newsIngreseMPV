import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { ensureSchema } from "@/lib/mongodb";
import { ParseRss, type IngestResult } from "@/lib/rssparse";
import { AiSum, type SummarizeResult } from "@/lib/sum";

// Most of this is Gemini calls. 300s is the Vercel Hobby limit with Fluid compute.
export const maxDuration = 300;

// Time kept after the last summary for the backlog count and the response.
const RESPONSE_MARGIN_MS = 15_000;

// Vercel Cron sends `Authorization: Bearer $CRON_SECRET`. Without a configured
// secret nobody gets in, so a missing env var can't open up Gemini spend.
function authorized(request: Request): boolean {
    const secret = process.env.CRON_SECRET;
    if (!secret) {
        console.error("CRON_SECRET is not set; rejecting cron request");
        return false;
    }
    const given = Buffer.from(request.headers.get("authorization") ?? "");
    const expected = Buffer.from(`Bearer ${secret}`);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function GET(request: Request) {
    if (!authorized(request)) {
        return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
    }
    const deadline = Date.now() + maxDuration * 1000 - RESPONSE_MARGIN_MS;

    try {
        await ensureSchema();
    } catch (err) {
        // Without the unique indexes, ingesting could create duplicates.
        console.error("cron: schema setup failed", err);
        return NextResponse.json(
            { success: false, message: "Schema setup failed", errors: [`schema: ${message(err)}`] },
            { status: 500 },
        );
    }

    const errors: string[] = [];
    let ingest: IngestResult | undefined;
    let summary: SummarizeResult | undefined;

    try {
        ingest = await ParseRss();
    } catch (err) {
        // Keep going: the backlog can still be summarized while the feed is down.
        console.error("cron: ingest failed", err);
        errors.push(`ingest: ${message(err)}`);
    }

    try {
        summary = await AiSum({ deadline });
        errors.push(...summary.errors);
    } catch (err) {
        console.error("cron: summarize failed", err);
        errors.push(`summarize: ${message(err)}`);
    }

    // A few unusable model outputs are normal; a stage throwing, or every
    // attempted summary failing, is not.
    const success = !!ingest && !!summary && (summary.attempted === 0 || summary.summarized > 0);
    const body = {
        success,
        fetched: ingest?.fetched ?? null,
        ingested: ingest?.ingested ?? null,
        summarized: summary?.summarized ?? null,
        failed: summary?.failed ?? null,
        backlog: summary?.backlog ?? null,
        gaveUp: summary?.gaveUp ?? null,
        stoppedEarly: summary?.stoppedEarly ?? null,
        errors,
    };
    console.log("cron:", JSON.stringify(body));
    return NextResponse.json(body, { status: success ? 200 : 500 });
}
