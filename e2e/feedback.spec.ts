/**
 * ご意見・ご要望（#449）。全ページの下から開いて送れる。受け口（/feedback/send）は E2E の静的サーバーに
 * 無いので、ブラウザで受けて中身を見る（店のページの報告と同じ）。
 */
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { FEEDBACK_ACCEPTED, FEEDBACK_PAUSED } from "../src/utils/feedback-messages";

const SHOP = "http://localhost:3134/shop/verified-92ef12e00d9cdbe20df1/";
test.use({ viewport: { width: 390, height: 844 } });

async function answer(page: Page, status: number, message: string) {
  const bodies: unknown[] = [];
  await page.route("**/feedback/send", async (route) => {
    bodies.push(route.request().postDataJSON());
    await route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify({ message }),
    });
  });
  return bodies;
}

test("ページの下から開き、種類と本文を送ると、前のページのパスも一緒に届く", async ({ page }) => {
  const bodies = await answer(page, 201, FEEDBACK_ACCEPTED);
  await page.goto(SHOP);
  await page
    .getByRole("navigation", { name: "このサイトについて" })
    .getByRole("link", { name: "ご意見・ご要望を送る" })
    .click();
  await expect(page).toHaveURL(/\/feedback\/$/);
  await expect(page.getByRole("heading", { level: 1, name: "ご意見・ご要望" })).toBeVisible();
  await expect(page.getByText(/個人情報は書かないでください。/)).toBeVisible();
  // 「返信はしません」は書かない（オーナーの判断、2026-12-02）。
  await expect(page.getByText(/返信/)).toHaveCount(0);
  await page.getByRole("radio", { name: "不満・不具合" }).check();
  await page.getByLabel("内容").fill("地図の印が重なって押しにくい");
  await expect(page.getByText("14 / 500 字")).toBeVisible();
  // 押せるものは 44px 以上（DESIGN.md 7 節）。
  for (const el of [
    page.getByRole("button", { name: "送る" }),
    page.locator("label", { has: page.getByRole("radio", { name: "要望" }) }),
  ])
    expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.getByRole("button", { name: "送る" }).click();
  await expect(page.getByRole("status")).toHaveText(FEEDBACK_ACCEPTED);
  expect(bodies).toEqual([
    {
      kind: "complaint",
      body: "地図の印が重なって押しにくい",
      page: "/shop/verified-92ef12e00d9cdbe20df1/",
    },
  ]);
  await expect(page.getByRole("link", { name: "元のページへ戻る" })).toHaveAttribute(
    "href",
    "/shop/verified-92ef12e00d9cdbe20df1/",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("1 日の上限で止めているときは、サーバーの文を失敗として読み上げ、本文を消さない", async ({
  page,
}) => {
  await answer(page, 503, FEEDBACK_PAUSED);
  await page.goto("http://localhost:3134/feedback/");
  await page.getByLabel("内容").fill("要望です");
  await page.getByRole("button", { name: "送る" }).click();
  await expect(page.getByRole("alert")).toHaveText(FEEDBACK_PAUSED);
  await expect(page.getByLabel("内容")).toHaveValue("要望です");
});

test("キーボードだけで種類を選んで送れる", async ({ page }) => {
  const bodies = await answer(page, 201, FEEDBACK_ACCEPTED);
  await page.goto("http://localhost:3134/feedback/");
  await page.getByRole("radio", { name: "要望" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "その他" })).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("内容")).toBeFocused();
  await page.keyboard.type("その他の声");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "送る" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText(FEEDBACK_ACCEPTED);
  expect(bodies).toEqual([{ kind: "other", body: "その他の声" }]);
});

test("診断の結果の札から来たら、タイプの札・書き出しの例・接頭辞付きの本文で送り、送った内容を見せる", async ({
  page,
}) => {
  const bodies = await answer(page, 201, FEEDBACK_ACCEPTED);
  const { ALL_TYPES } = await import("../src/utils/shindan-editions");
  const [key, type] = Object.entries(ALL_TYPES)[0];
  await page.goto(`http://localhost:3134/feedback/?from=shindan&type=${key}&verdict=miss`);
  await expect(page.getByText(`${type.name}の結果について・ちょっと違う`)).toBeVisible();
  const box = page.getByLabel("内容");
  await expect(box).toHaveAttribute("placeholder", /どこが違ったか/);
  // 接頭辞は欄に入れない。
  await expect(box).toHaveValue("");
  await box.fill("<b>本当はそのまま派</b>");
  await page.getByRole("button", { name: "送る" }).click();
  await expect(page.getByRole("status")).toHaveText(FEEDBACK_ACCEPTED);
  expect(bodies).toEqual([
    { kind: "request", body: `【診断: ${type.name}・ちょっと違う】<b>本当はそのまま派</b>` },
  ]);
  // 送った内容は文字として出す（HTML として解釈しない）。接頭辞は見せない。
  await expect(page.getByText("送った内容: <b>本当はそのまま派</b>")).toBeVisible();
  await expect(page.locator("main b")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "近くの家系を探す" })).toHaveAttribute(
    "href",
    "/match/",
  );
  await expect(page.getByRole("link", { name: "家系タイプ診断へ戻る" })).toHaveAttribute(
    "href",
    "/shindan/",
  );
});

test("知らないタイプ・不正な当たり外れでは、ふつうのページにする。ページの下に自分へのリンクを出さない", async ({
  page,
}) => {
  await page.goto("http://localhost:3134/feedback/?from=shindan&type=nope&verdict=hit");
  await expect(page.getByText(/の結果について/)).toHaveCount(0);
  await expect(page.getByLabel("内容")).toHaveAttribute("placeholder", "例: 駅の名前から探したい");
  const links = page.getByRole("navigation", { name: "このサイトについて" }).getByRole("link");
  await expect(links).toHaveText(["プライバシーポリシー", "利用規約"]);
});
