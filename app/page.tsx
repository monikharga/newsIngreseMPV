import Rss from "@/app/rss/rss-view";
import { getStories, PAGE_SIZE, parsePage } from "@/lib/news";

export default async function Home({ searchParams }: PageProps<"/">) {
  const p = parsePage((await searchParams).p);

  // Render pages 1..p, not just page p. The earlier pages have to be back in
  // the DOM or the document is too short to hold the restored scroll offset.
  const { items, hasMore, total } = await getStories(p);

  // A ?p= past the last page renders everything there is; don't keep
  // carrying the oversized number into article links.
  const page = hasMore ? p : Math.min(p, Math.max(1, Math.ceil(items.length / PAGE_SIZE)));

  return <Rss items={items} page={page} hasMore={hasMore} total={total} />;
}
