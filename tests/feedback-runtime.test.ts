/**
 * ご意見・ご要望の受け口（#449）を、本番と同じ workerd と D1 の移行で確かめる。作りは reports-runtime.test.ts と同じ。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestHarness, unstable_readConfig, type TestHarness } from "wrangler";
import { feedbackQuery } from "../scripts/dev/feedback-query.ts";
import { DAILY_LIMITS } from "../server/lib/sign-in-gate";
import {
  FEEDBACK_ACCEPTED,
  FEEDBACK_MAX,
  FEEDBACK_PATH,
  FEEDBACK_PAUSED,
  FEEDBACK_PREFIX_MAX,
} from "../src/utils/feedback-messages";

const config = unstable_readConfig(
  { config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)) },
  { hideWarnings: true },
);
let harness: TestHarness;
let root: string;
let db: D1Database;
const SEND_URL = `http://localhost${FEEDBACK_PATH}`;
const send = (body: unknown, headers: Record<string, string> = {}) =>
  harness.fetch(SEND_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://localhost", ...headers },
    body: JSON.stringify(body),
  });
const rows = () => db.prepare("SELECT * FROM feedback ORDER BY received_at, id").all();
const ok = { kind: "request", body: "地図をもっと広くしてほしい", page: "/shindan/" };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "iekei-feedback-"));
  harness = createTestHarness({
    root,
    workers: [
      {
        config: {
          name: "feedback-test",
          compatibility_date: config.compatibility_date,
          compatibility_flags: config.compatibility_flags,
          main: fileURLToPath(new URL("./fixtures/feedback-worker.ts", import.meta.url)),
          d1_databases: [
            {
              binding: "VISITS",
              database_name: "test-feedback",
              database_id: "test-feedback",
              migrations_dir: fileURLToPath(new URL("../migrations", import.meta.url)),
            },
          ],
        },
      },
    ],
  });
  await harness.listen();
  const worker = harness.getWorker<{ VISITS: D1Database }>();
  await worker.applyD1Migrations("VISITS");
  db = (await worker.getEnv()).VISITS;
}, 30000);
afterEach(async () => {
  try {
    await harness?.close();
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}, 30000);

it("3 種類の声を、本文をそのまま（エスケープせず）未処理で保存し、接続元は持たない", async () => {
  for (const kind of ["request", "complaint", "other"]) {
    const response = await send(
      { ...ok, kind, body: `<b>${kind}</b>' OR 1=1 --` },
      {
        "CF-Connecting-IP": kind,
      },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ message: FEEDBACK_ACCEPTED });
  }
  const saved = (await rows()).results;
  expect(saved).toHaveLength(3);
  expect(saved.map((r) => r.status)).toEqual(["open", "open", "open"]);
  expect(saved[0]).toMatchObject({
    body: "<b>request</b>' OR 1=1 --",
    page: "/shindan/",
    issue: null,
  });
  expect(Object.keys(saved[0])).toEqual([
    "id",
    "kind",
    "body",
    "page",
    "received_at",
    "status",
    "issue",
    "handled_at",
  ]);
  // 読み取りの口は作らない。
  expect((await harness.fetch(SEND_URL)).status).toBe(405);
});

it("同じ接続元から 1 分に 4 件目は断り、保存しない（本番の設定も 1 分 3 件）", async () => {
  const limiter = config.ratelimits?.find((r) => r.name === "FEEDBACK_LIMITER");
  expect(limiter?.simple).toEqual({ limit: 3, period: 60 });
  for (let i = 0; i < 3; i++) expect((await send(ok)).status).toBe(201);
  const fourth = await send(ok);
  expect(fourth.status).toBe(429);
  expect(fourth.headers.get("Retry-After")).toBe("60");
  expect((await rows()).results).toHaveLength(3);
  // 別の接続元は通る。
  expect((await send(ok, { "CF-Connecting-IP": "other" })).status).toBe(201);
});

it("サイト全体で 1 日 100 件を超えたら、受付停止を返して保存しない", async () => {
  expect(DAILY_LIMITS.feedback).toBe(100);
  for (let i = 0; i < 100; i++)
    expect((await send(ok, { "CF-Connecting-IP": `ip-${i}` })).status).toBe(201);
  const over = await send(ok, { "CF-Connecting-IP": "ip-new" });
  expect(over.status).toBe(503);
  expect(await over.json()).toEqual({ message: FEEDBACK_PAUSED });
  expect((await rows()).results).toHaveLength(100);
}, 60000);

it("4KiB を超える本文・形の違う本文は断り、その日の枠を使わない", async () => {
  expect((await send({ ...ok, body: "x".repeat(5000) })).status).toBe(413);
  for (const [i, body] of [
    { ...ok, body: " " },
    // 本文 500 字＋診断の接頭辞 40 字まで（#449）。それを 1 字でも超えたら断る。
    { ...ok, body: "家".repeat(FEEDBACK_MAX + FEEDBACK_PREFIX_MAX + 1) },
    { ...ok, kind: "bug" },
    { ...ok, page: "https://other.example/" },
    { ...ok, page: "/search?q=secret" },
    { ...ok, email: "a@example.com" },
    { kind: "request" },
  ].entries())
    expect((await send(body, { "CF-Connecting-IP": `bad-${i}` })).status).toBe(400);
  expect(
    (
      await send(
        { ...ok, body: "家".repeat(FEEDBACK_MAX + FEEDBACK_PREFIX_MAX) },
        { "CF-Connecting-IP": "x" },
      )
    ).status,
  ).toBe(201);
  expect((await rows()).results).toHaveLength(1);
});

it("別のページ（別 origin）・Origin の無い送信・JSON 以外を断る", async () => {
  expect((await send(ok, { Origin: "https://other.example" })).status).toBe(403);
  const noOrigin = await harness.fetch(SEND_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ok),
  });
  expect(noOrigin.status).toBe(403);
  const text = await harness.fetch(SEND_URL, {
    method: "POST",
    headers: { "Content-Type": "text/plain", Origin: "http://localhost" },
    body: JSON.stringify(ok),
  });
  expect(text.status).toBe(415);
  expect((await rows()).results).toEqual([]);
});

it("npm run feedback の SQL で、未処理を読み、処理済みにしても消えない", async () => {
  for (const ip of ["a", "b"]) await send(ok, { "CF-Connecting-IP": ip });
  const [first, second] = (await rows()).results as { id: string }[];
  const now = new Date("2026-12-07T00:00:00.000Z");
  const done = await db.prepare(feedbackQuery(["done", first.id, "451"], now)).all();
  expect(done.results).toEqual([
    { id: first.id, status: "done", issue: 451, handled_at: now.toISOString() },
  ]);
  const open = (await db.prepare(feedbackQuery(["list"])).all()).results as { id: string }[];
  expect(open.map((r) => r.id)).toEqual([second.id]);
  const all = (await db.prepare(feedbackQuery(["list", "--all"])).all()).results;
  expect(all).toHaveLength(2);
  // 自由記述や SQL を ID・issue 番号の位置に入れさせない。
  for (const args of [
    ["done", "' OR 1=1 --"],
    ["done", first.id, "1; DROP TABLE feedback"],
    ["list", "--everything"],
    ["delete", first.id],
  ])
    expect(() => feedbackQuery(args)).toThrow("使い方");
});
