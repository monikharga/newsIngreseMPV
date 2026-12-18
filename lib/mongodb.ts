import { MongoClient, type Collection, type Db, type Document, type ObjectId } from "mongodb";
import dns from "node:dns";

// Node picks its resolver from the OS. On Windows the WSL virtual adapter has
// the lowest interface metric and no DNS servers, so Node can end up with
// 127.0.0.1 where nothing is listening — every mongodb+srv:// SRV lookup then
// fails with "querySrv ECONNREFUSED". Windows' own resolver falls back across
// adapters; Node's does not. Only override when we detect that broken state,
// so hosted environments (Vercel) keep their platform resolver.
const configured = process.env.DNS_SERVERS?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const isBroken = (servers: string[]) =>
  servers.length === 0 || servers.every((s) => s.startsWith("127.") || s === "::1");

// `dns` and `dns.promises` keep separate resolver lists, and the driver's SRV
// lookup goes through `dns.promises` — so both have to be set.
for (const resolver of [dns, dns.promises]) {
  if (configured?.length) {
    resolver.setServers(configured);
  } else if (isBroken(resolver.getServers())) {
    resolver.setServers(["8.8.8.8", "1.1.1.1"]);
  }
}

const uri = process.env.MONGODB_URI;

if (!uri) {
  throw new Error("Please define MONGODB_URI in .env.local");
}

const mongoUri: string = uri;

export const DB_NAME = "rssnews";

// A module-level `client.connect()` caches its rejection forever: one transient
// DNS or network blip and every request 500s until the process restarts. Keep
// the successful connection cached, but let a failed one be retried.
const globalForMongo = globalThis as typeof globalThis & {
  _mongoClientPromise?: Promise<MongoClient>;
  _mongoSchemaPromise?: Promise<void>;
};

export default function getClient(): Promise<MongoClient> {
  if (!globalForMongo._mongoClientPromise) {
    globalForMongo._mongoClientPromise = new MongoClient(mongoUri).connect().catch(
      (err) => {
        globalForMongo._mongoClientPromise = undefined;
        throw err;
      },
    );
  }
  return globalForMongo._mongoClientPromise;
}

export async function getDb(): Promise<Db> {
  return (await getClient()).db(DB_NAME);
}

// Indexes and one-off backfills for the ingestion pipeline. Every step is
// idempotent (createIndex is a no-op when the index exists, the backfills only
// match documents that still need them), so the cron runs it on each cold start.
// Same caching rule as the client: keep success, retry after failure.
export function ensureSchema(): Promise<void> {
  if (!globalForMongo._mongoSchemaPromise) {
    globalForMongo._mongoSchemaPromise = migrate().catch((err) => {
      globalForMongo._mongoSchemaPromise = undefined;
      throw err;
    });
  }
  return globalForMongo._mongoSchemaPromise;
}

async function migrate() {
  const db = await getDb();
  const news = db.collection("news");
  const ainews = db.collection("ainews");

  // Unique guids make repeated or overlapping runs safe. If duplicates already
  // exist this throws, which is better than quietly letting more in.
  await Promise.all([
    news.createIndex({ guid: 1 }, { unique: true }),
    news.createIndex({ summarized: 1, pubdate: -1 }),
    ainews.createIndex({ guid: 1 }, { unique: true }),
    ainews.createIndex({ pubdate: -1, _id: -1 }),
  ]);

  // pubdate used to be stored as the feed's RFC-822 string, which sorts
  // alphabetically (by weekday name) rather than by time.
  await Promise.all([pubdatesToDates(news), pubdatesToDates(ainews)]);

  // This feed's guid is the article URL, so older documents can get a link too.
  await Promise.all(
    [news, ainews].map((coll) =>
      coll.updateMany(
        { link: { $exists: false }, guid: { $regex: /^https?:\/\// } },
        [{ $set: { link: "$guid" } }],
      ),
    ),
  );

  // Articles ingested before the `summarized` flag existed: derive it from ainews.
  const unflagged = await news
    .aggregate<{ _id: ObjectId; done: boolean }>([
      { $match: { summarized: { $exists: false } } },
      { $lookup: { from: "ainews", localField: "guid", foreignField: "guid", as: "summary" } },
      { $project: { done: { $gt: [{ $size: "$summary" }, 0] } } },
    ])
    .toArray();
  for (const done of [true, false]) {
    const ids = unflagged.filter((d) => d.done === done).map((d) => d._id);
    if (ids.length > 0) {
      await news.updateMany(
        { _id: { $in: ids } },
        { $set: { summarized: done, summaryAttempts: 0 } },
      );
    }
  }
}

async function pubdatesToDates(coll: Collection<Document>) {
  const stale = await coll
    .find({ pubdate: { $type: "string" } }, { projection: { pubdate: 1 } })
    .toArray();
  const ops = stale.flatMap((doc) => {
    const date = new Date(doc.pubdate);
    return Number.isNaN(date.getTime())
      ? []
      : [{ updateOne: { filter: { _id: doc._id }, update: { $set: { pubdate: date } } } }];
  });
  if (ops.length > 0) await coll.bulkWrite(ops, { ordered: false });
}
