import Link from "next/link";
import { SiteHeader } from "@/app/rss/site-chrome";

export default function ArticleNotFound() {
    return (
        <main className="min-h-screen bg-[#F4F0E6] text-[#241B2F]">

            <SiteHeader />

            <div className="mx-auto max-w-3xl px-5 py-24 text-center">

                <p className="mb-4 text-xs font-bold uppercase tracking-[0.3em] text-[#B63872]">
                    404
                </p>

                <h1 className="font-display text-5xl font-semibold">
                    Story not found.
                </h1>

                <p className="mx-auto mt-5 max-w-md text-sm leading-6 text-[#665D69]">
                    This story may have been removed or is no longer
                    available in MiniRead.
                </p>

                <Link
                    href="/"
                    className="mt-8 inline-flex items-center gap-3 border-2 border-[#241B2F] bg-[#241B2F] px-5 py-3 text-sm font-bold text-[#D7F36A] transition hover:bg-[#B63872]"
                >
                    ← Back to MiniRead
                </Link>

            </div>

        </main>
    );
}
