import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";

/*
 * 最初の 3 軒が接続元からの推定（「〇〇付近」）で出ていても、「近くで（現在地から）」と
 * 「現在地で出し直す」では端末の位置を使う（#364）。E2E のサーバーは接続元の位置を引かないので、
 * 最初の検索の要求にさいたま市の推定の位置（source: edge）を足して、本番の初めの状態を作る。
 * 端末の位置は横浜駅。公開 Nominatim には問い合わせない（座標をそのまま渡す）。
 */
const WEB = "http://localhost:3134";
const SAITAMA = { lat: 35.8617, lon: 139.6455, label: "さいたま市", source: "edge" };
const YOKOHAMA = { latitude: 35.4658, longitude: 139.6222 };

/** 位置の無い最初の検索だけ、推定の位置を足して送る。 */
async function startFromEdge(page: Page, tool: string) {
  await page.route("**/mcp", async (route) => {
    const body = route.request().postDataJSON();
    const args = body?.params?.arguments;
    if (body?.params?.name === tool && args && args.lat === undefined) {
      Object.assign(args, SAITAMA);
      return route.continue({ postData: JSON.stringify(body) });
    }
    return route.continue();
  });
}

async function allowYokohama(page: Page) {
  await page.context().grantPermissions(["geolocation"], { origin: WEB });
  await page.context().setGeolocation(YOKOHAMA);
}

const decideTitle = (page: Page) => page.locator("main h2[data-announce]").first();

async function openTop(page: Page) {
  await startFromEdge(page, "decide-iekei-ramen");
  await page.goto(WEB);
  await expect(page.locator("main")).toHaveAttribute("data-pending-calls", "0");
  await expect(decideTitle(page)).toContainText("さいたま市");
}

test("推定の位置で出ていても、券売機の「近くで」は端末の位置の 3 軒を出す（#364）", async ({
  page,
}) => {
  // 許可は開いた後に出す。開く前から許可があると、最初の 3 軒から端末の位置になる（#398）。
  await openTop(page);
  await allowYokohama(page);
  await page.getByRole("button", { name: /^近くで/ }).click();
  await page.getByRole("button", { name: /^この条件で 3 軒を出す/ }).click();
  await expect(decideTitle(page)).toHaveText(/^迷ったらこの 3 軒（現在地）$/);
});

/** 端末の位置を求めた回数を数える（許可の問い合わせを出していないかを見る）。 */
async function countPositionRequests(page: Page) {
  await page.addInitScript(() => {
    const geo = navigator.geolocation;
    const original = geo.getCurrentPosition.bind(geo);
    (window as unknown as { positionRequests: number }).positionRequests = 0;
    geo.getCurrentPosition = (...args) => {
      (window as unknown as { positionRequests: number }).positionRequests += 1;
      original(...args);
    };
  });
  return () =>
    page.evaluate(() => (window as unknown as { positionRequests: number }).positionRequests);
}

const nearbyTab = (page: Page) =>
  page
    .getByRole("navigation", { name: "探し方" })
    .getByRole("button", { name: "現在地から", exact: true });

test("位置の許可が済んでいれば、最初の 3 軒を端末の位置で出す（#398）", async ({ page }) => {
  await allowYokohama(page);
  await startFromEdge(page, "decide-iekei-ramen");
  await page.goto(WEB);
  await expect(page.locator("main")).toHaveAttribute("data-pending-calls", "0");
  await expect(decideTitle(page)).toHaveText(/^迷ったらこの 3 軒（現在地）$/);
});

test("推定の 3 軒のあとでも、許可が済んでいれば「現在地から」を 1 回押すだけで端末の位置になる（#398）", async ({
  page,
}) => {
  await openTop(page);
  await allowYokohama(page);
  await nearbyTab(page).click();
  await expect(page.locator("main")).toHaveAttribute("data-pending-calls", "0");
  await expect(page.getByText("基準: 現在地", { exact: true })).toBeVisible();
});

test("位置の許可がまだなら、問い合わせを出さずに推定の位置で出す（#398）", async ({ page }) => {
  await page.context().clearPermissions();
  const requests = await countPositionRequests(page);
  await openTop(page);
  // 「現在地から」へ移っても推定の基準のまま。端末の位置は求めない。
  await nearbyTab(page).click();
  await expect(page.locator("main")).toHaveAttribute("data-pending-calls", "0");
  await expect(page.getByText(/^基準: さいたま市（/)).toBeVisible();
  expect(await requests()).toBe(0);
});

test("位置情報を拒否したときは、今までどおり推定の位置で出す（#364）", async ({ page }) => {
  await page.context().clearPermissions();
  await openTop(page);
  await page.getByRole("button", { name: /^近くで/ }).click();
  await page.getByRole("button", { name: /^この条件で 3 軒を出す/ }).click();
  await expect(page.locator("main")).toHaveAttribute("data-pending-calls", "0");
  await expect(decideTitle(page)).toContainText("さいたま市");
});

test("推定の位置のときは見出しのすぐ下の「今いる場所で出す」から、端末の位置の 3 軒に変わる（#364・#440）", async ({
  page,
}) => {
  await openTop(page);
  await allowYokohama(page);
  const before = await page
    .locator("ul > li > button[data-shop-id]")
    .first()
    .getAttribute("data-shop-id");
  const again = page.getByRole("button", { name: "今いる場所で出す" });
  // 1 枚目の食券より上にあり、推定の間は 3 枚の下の「現在地で出し直す」は出さない（同じボタンを 2 つ置かない）。
  const card = page.locator("ul > li > button[data-shop-id]").first();
  expect((await again.boundingBox())!.y).toBeLessThan((await card.boundingBox())!.y);
  await expect(page.getByRole("button", { name: "現在地で出し直す" })).toHaveCount(0);
  // キーボードで押す（焦点を戻すのはキーボードで押したときだけ。#156）。
  await again.focus();
  await page.keyboard.press("Enter");
  await expect(decideTitle(page)).toHaveText(/^迷ったらこの 3 軒（現在地）$/);
  await expect(page.locator("ul > li > button[data-shop-id]").first()).not.toHaveAttribute(
    "data-shop-id",
    before ?? "",
  );
  // 端末の位置になったので、見出しの下のボタンは消え、3 枚の下の「現在地で出し直す」に焦点が移る。
  await expect(again).toHaveCount(0);
  await expect(page.getByRole("button", { name: "現在地で出し直す" })).toBeFocused();
});

test("家系マッチも、推定の場所から端末の位置で出し直せる（#364）", async ({ page }) => {
  await allowYokohama(page);
  await page.setViewportSize({ width: 375, height: 844 });
  await startFromEdge(page, "find-nearby-iekei-ramen");
  await page.goto(`${WEB}/match/`);
  const card = page.locator("article[data-shop-id]:not([aria-hidden])");
  await expect(card).toBeVisible();
  await expect(page.getByText(/さいたま市/).first()).toBeVisible();
  // 375px でも場所の名前を切らない（ボタンに押されて「さ…」になった）。
  const place = page.getByText(/さいたま市/).first();
  expect(await place.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const before = await card.getAttribute("data-shop-id");
  // 押した後も見出しの行の高さを変えない。札の上の「この先 1km 以内に…」は近くの店の数で出たり消えたりするので、
  // データに左右されない見出しの下（フィーバーのゲージ）の位置で見る（#470 でデータが変わり、札の位置で見ると落ちた）。
  const gauge = page.getByText("フィーバーまで");
  const top = await gauge.boundingBox();
  await page.getByRole("button", { name: "現在地で出し直す" }).click();
  await expect(page.getByText("現在地", { exact: true })).toBeVisible();
  await expect(card).not.toHaveAttribute("data-shop-id", before ?? "");
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  expect((await gauge.boundingBox())?.y).toBeCloseTo(top?.y ?? 0, 0);
  // ボタンは出したまま（消すと行が詰まって札がずれる）。
  await expect(page.getByRole("button", { name: "現在地で出し直す" })).toBeVisible();
});

/** 端末の位置の検索（source: precise）の応答を、release() まで止めておく。 */
async function holdPreciseSearch(page: Page) {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/mcp", async (route) => {
    const body = route.request().postDataJSON();
    if (body?.params?.arguments?.source === "precise") await gate;
    return route.fallback();
  });
  return () => release?.();
}

test("家系マッチで払っている途中に出し直しが届いても、前の山の札の決定を新しい山に持ち込まない（#364）", async ({
  page,
}) => {
  await allowYokohama(page);
  await startFromEdge(page, "find-nearby-iekei-ramen");
  const release = await holdPreciseSearch(page);
  await page.goto(`${WEB}/match/`);
  const card = page.locator("article[data-shop-id]:not([aria-hidden])");
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  await page.getByRole("button", { name: "現在地で出し直す" }).click();
  // 出し直しの応答を止めたまま「行きたい」で払い始め、札が飛んでいる間（約 220ms）に応答を返す。
  await page.getByRole("button", { name: /^行きたい →/ }).click();
  release();
  await expect(page.getByText("現在地", { exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  await expect(page.getByRole("button", { name: /^行きたいリスト \d+$/ })).toHaveText(
    "行きたいリスト 0",
  );
});

test("家系マッチで前の場所の続きが遅れて届いても、新しい山に混ぜない（#364）", async ({ page }) => {
  await allowYokohama(page);
  // 後から登録した route が先に動く。推定の位置を足す方より後に登録して、先に止める。
  await startFromEdge(page, "find-nearby-iekei-ramen");
  let releaseNext: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => (releaseNext = resolve));
  let heldNext = false;
  await page.route("**/mcp", async (route) => {
    const args = route.request().postDataJSON()?.params?.arguments;
    // 推定の場所（さいたま市）の続き（offset 20）だけ止める。
    if (args?.source === "edge" && args.offset > 0) {
      heldNext = true;
      await gate;
    }
    return route.fallback();
  });
  await page.goto(`${WEB}/match/`);
  const card = page.locator("article[data-shop-id]:not([aria-hidden])");
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  // 残りが少なくなると続きを先に取る。15 枚払うと、さいたま市の続きが出て止まる。
  for (let i = 1; i <= 15; i++) {
    await page.keyboard.press("ArrowLeft");
    await expect(card).toHaveAttribute("aria-label", new RegExp(`^${i + 1}枚目、`));
  }
  await expect.poll(() => heldNext).toBe(true);
  await page.getByRole("button", { name: "現在地で出し直す" }).click();
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  releaseNext?.();
  await page.waitForTimeout(500);
  // 横浜駅の 20 軒を払い、範囲を広げた 21 枚目が、さいたま市の続きではない。
  for (let i = 1; i <= 20; i++) {
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(260);
  }
  await page.getByRole("button", { name: "範囲を広げる" }).click();
  await expect(card).toHaveAttribute("aria-label", /^21枚目、/);
  await expect(card).not.toContainText("埼玉県");
});

test("家系マッチで「現在地で出し直す」を待つ間に押し直しても、検索を重ねない（#364）", async ({
  page,
}) => {
  await allowYokohama(page);
  await startFromEdge(page, "find-nearby-iekei-ramen");
  const release = await holdPreciseSearch(page);
  let precise = 0;
  page.on("request", (request) => {
    if (request.postDataJSON?.()?.params?.arguments?.source === "precise") precise++;
  });
  await page.goto(`${WEB}/match/`);
  await expect(page.locator("article[data-shop-id]:not([aria-hidden])")).toBeVisible();
  const again = page.getByRole("button", { name: "現在地で出し直す" });
  await again.click();
  await expect(page.getByRole("status")).toHaveText("現在地を確かめています…");
  await again.click();
  release();
  await expect(page.getByText("現在地", { exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  expect(precise).toBe(1);
  await expect(page.getByRole("status")).toHaveText("");
});

test("家系マッチで出し直しの通信が失敗したら、山はそのままで失敗を伝える（#364）", async ({
  page,
}) => {
  await allowYokohama(page);
  await startFromEdge(page, "find-nearby-iekei-ramen");
  await page.route("**/mcp", async (route) => {
    if (route.request().postDataJSON()?.params?.arguments?.source === "precise")
      return route.abort();
    return route.fallback();
  });
  await page.goto(`${WEB}/match/`);
  const card = page.locator("article[data-shop-id]:not([aria-hidden])");
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  const before = await card.getAttribute("data-shop-id");
  await page.getByRole("button", { name: "現在地で出し直す" }).click();
  await expect(page.getByRole("status")).toHaveText("通信に失敗しました。もう一度押してください。");
  await expect(card).toHaveAttribute("data-shop-id", before ?? "");
  await expect(page.getByText(/さいたま市/).first()).toBeVisible();
});

test("「現在地で出し直す」の位置を待つ間に券売機の条件を変えたら、古い条件で出し直さない（#364）", async ({
  page,
}) => {
  // 位置の取得を止めておき、テストから返す。
  await page.addInitScript(() => {
    const pending: PositionCallback[] = [];
    Object.assign(window, {
      releasePosition: () =>
        pending.shift()?.({
          coords: { latitude: 35.4658, longitude: 139.6222 },
          timestamp: Date.now(),
        } as GeolocationPosition),
    });
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (success: PositionCallback) => pending.push(success) },
    });
  });
  await openTop(page);
  await page.getByRole("button", { name: "今いる場所で出す" }).click();
  const rich = page.getByRole("button", { name: "直系・濃厚", exact: true });
  await rich.click();
  await page.evaluate(() =>
    (window as unknown as { releasePosition: () => void }).releasePosition(),
  );
  await page.waitForTimeout(800);
  await expect(page.locator("main")).toHaveAttribute("data-pending-calls", "0");
  // 選び直したキーは戻らず、3 軒も古い条件（こだわらない）で入れ替わらない。
  await expect(rich).toHaveAttribute("aria-pressed", "true");
  await expect(decideTitle(page)).toContainText("さいたま市");
});

test("家系マッチで同じ場所に出し直して上の札が同じ店でも、そのあと払える（#364）", async ({
  page,
}) => {
  await allowYokohama(page);
  await startFromEdge(page, "find-nearby-iekei-ramen");
  await page.goto(`${WEB}/match/`);
  const card = page.locator("article[data-shop-id]:not([aria-hidden])");
  const again = page.getByRole("button", { name: "現在地で出し直す" });
  await again.click();
  await expect(page.getByText("現在地", { exact: true })).toBeVisible();
  const top = await card.getAttribute("data-shop-id");
  // 同じ場所でもう一度。応答を止めたまま払い始め、飛んでいる間に返す（上の札は同じ店）。
  const release = await holdPreciseSearch(page);
  await again.click();
  await page.getByRole("button", { name: /^行きたい →/ }).click();
  release();
  await expect(page.getByRole("status")).toHaveText("");
  await expect(card).toHaveAttribute("data-shop-id", top ?? "");
  await expect(card).toHaveAttribute("aria-label", /^1枚目、/);
  await page.getByRole("button", { name: /^行きたい →/ }).click();
  await expect(card).toHaveAttribute("aria-label", /^2枚目、/);
});
