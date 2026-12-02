/**
 * Cloudflare Workers のエントリポイント。
 * MCP の Streamable HTTP を /mcp で受ける（ステートレス構成）。
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import {
  handleOAuth,
  signInChallenge,
  finishSignIn,
  isOAuthPath,
  isResourceMetadataPath,
  resourceMetadata,
  startSignIn,
  visitorOf,
  type AuthEnv,
} from "./lib/oauth.ts";
import { createServer } from "./server.ts";
import type { ServerDeps } from "./types/deps.ts";
import { MEMBER_TOOLS } from "./utils/tool-metadata.ts";
import { GeocodeGate } from "./lib/geocode-gate.ts";
import { geocodeCacheStore } from "./lib/geocode-cache.ts";
import { allowSignIn, SignInGate, type SignInEntry } from "./lib/sign-in-gate.ts";
import { recordUsage, usageEvent } from "./lib/usage.ts";
import { d1Visits } from "./lib/visits.ts";
import { handleFeedback } from "./lib/feedback-endpoint.ts";
import { FEEDBACK_PATH } from "../src/utils/feedback-messages.ts";
import { handleReport } from "./lib/report-endpoint.ts";
import { MAP_TILES_PATH, serveMapTiles } from "./lib/map-tiles.ts";
import { readLimited } from "./utils/read-limited.ts";

// wrangler が Durable Object のクラスを探すのは、入口のモジュールの export。
export { GeocodeGate, SignInGate };

interface Env extends AuthEnv {
  VISITS: D1Database;
  /** 地名検索（Nominatim）の連打止め。接続元ごとに数える。 */
  GEOCODE_LIMITER?: RateLimit;
  REPORT_LIMITER?: RateLimit;
  /** ご意見・ご要望の連打止め。接続元ごとに 1 分 3 件（#449）。 */
  FEEDBACK_LIMITER?: RateLimit;
  /** 動的クライアント登録（/register）の連打止め。接続元ごとに数える（#259）。 */
  REGISTER_LIMITER?: RateLimit;
  /** 許可画面（GET /authorize）の連打止め。接続元ごとに数える（#427）。 */
  AUTHORIZE_LIMITER?: RateLimit;
  /** KV へ書くサインインの入口を、接続元ごとに 1 日で数える（#427）。 */
  SIGN_IN_GATE?: DurableObjectNamespace;
  /** Nominatim へ出ていく問い合わせの列。全体で 1 つ。 */
  GEOCODE_GATE?: DurableObjectNamespace;
  /** 使われているかを数える（Workers Analytics Engine）。手元の Node サーバーには無い。 */
  USAGE?: AnalyticsEngineDataset;
  /** 静的ページ（dist/web）。存在しない URL に Web の 404 ページを返すのに使う（#169）。 */
  ASSETS?: Fetcher;
  /**
   * ChatGPT のディレクトリへの申請（#47）でドメインを確かめる文字列。申請画面で受け取り、
   * Cloudflare のダッシュボードで Secret として入れる（コードもデプロイも要らない。秘密ではないが、
   * vars に書くと CI のデプロイのたびに wrangler.jsonc の値で上書きされるため）。
   */
  OPENAI_APPS_CHALLENGE?: string;
  /** 地図のデータ（日本の範囲の PMTiles、#246）。R2 をつなぐまでは無い。 */
  MAP_TILES?: R2Bucket;
}

/**
 * 存在しない URL。**ブラウザでページを開いた人にだけ** Web の 404 ページを返す（#169）。
 * 静的ページに無い URL は Worker に落ちてくる（Worker があると not_found_handling は効かない）。
 * MCP や認可の誤った URL（`/.well-known/*` など）と、HTML を求めていない呼び出しには、
 * 今どおり素の 404 を返す。
 */
async function notFound(request: Request, url: URL, env: Env): Promise<Response> {
  const wantsPage =
    request.method === "GET" &&
    (request.headers.get("Accept") ?? "").includes("text/html") &&
    !url.pathname.startsWith("/.well-known/");
  if (wantsPage && env.ASSETS) {
    const page = await env.ASSETS.fetch(new URL("/404.html", url));
    if (page.ok) return new Response(page.body, { status: 404, headers: page.headers });
  }
  return new Response("Not Found. MCP endpoint is /mcp", { status: 404, headers: CORS_HEADERS });
}

/** 認可サーバーが受け持つ道か（`/authorize` と Google からの戻りを含む）。 */
function isSignInPath(pathname: string): boolean {
  return isOAuthPath(pathname) || pathname === "/authorize" || pathname === "/callback/google";
}

/**
 * サインインが要る tool を呼ぼうとしているか。
 *
 * **まとめて送られた（配列の）本文も 1 件ずつ見る。** 1 件の形だけ見ていると、
 * 記録の tool を配列に包むだけで 401 をすり抜ける（実測: 直す前は 200）。
 * 1 件でも混ざっていれば全体を止める。
 */
function needsSignIn(body: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  return messages.some((message) => {
    const m = message as { method?: unknown; params?: { name?: unknown } } | null;
    return (
      m?.method === "tools/call" && (MEMBER_TOOLS as readonly unknown[]).includes(m.params?.name)
    );
  });
}

/**
 * KV へ書くサインインの入口の連打止め。`POST /register`（#259）と `GET /authorize`（#427）。
 * どちらも 1 回ごとに `OAUTH_KV` へ書き、KV の書き込みの枠（無料プランはアカウントで 1 日 1,000 件）を
 * 使い切られると、その日は全員のサインインが止まる。
 *
 * 1 分あたりの上限（Rate Limiting binding）と、1 日の上限（SignInGate）の両方を見る。1 分の方だけでは、
 * 1 分に 1 回でも 1 日で 1,440 回通る。1 分の方で止めた分は 1 日の数に入れない。
 *
 * **数えられないときは通す。** 止めるとサインインの入口がまるごと塞がる。通しても
 * 連打止めが無かったころに戻るだけ。
 */
async function signInLimited(
  request: Request,
  entry: SignInEntry,
  limiter: RateLimit | undefined,
  gate: DurableObjectNamespace | undefined,
): Promise<Response | null> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  let perMinute = true;
  try {
    if (limiter) perMinute = (await limiter.limit({ key: ip })).success;
  } catch {
    perMinute = true;
  }
  const perDay = perMinute && (await allowSignIn(gate, ip, entry));
  if (perMinute && perDay) return null;
  // 1 日の上限なら、日付が変わる（UTC の 0 時）まで。
  const retryAfter = perMinute
    ? Math.ceil(
        (Date.parse(new Date().toISOString().slice(0, 10)) + 86_400_000 - Date.now()) / 1000,
      )
    : 60;
  const description = perMinute
    ? "今日はこれ以上受け付けられません。明日お試しください"
    : "1 分後にお試しください";
  const headers = {
    ...CORS_HEADERS,
    "Retry-After": String(retryAfter),
    "Cache-Control": "no-store",
  };
  // 許可画面はブラウザで開くので文字で、登録はホストが理由を読めるよう OAuth のエラーの形で返す。
  if (entry === "authorize")
    return new Response(`サインインの画面を開く回数が多すぎます。${description}`, {
      status: 429,
      headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
    });
  return Response.json(
    {
      error: "temporarily_unavailable",
      error_description: `クライアントの登録が集中しています。${description}`,
    },
    { status: 429, headers },
  );
}

/**
 * /mcp の本文の上限（#429）。tool の呼び出しは 1 KiB 未満、`initialize` も数 KiB で、正規のホストの本文には
 * 十分な余裕がある。上限が無いと、全部を読んでから JSON にするので、大きな本文をそのまま抱える。
 */
const MCP_BODY_MAX = 64 * 1024;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
  /*
   * **WWW-Authenticate も読めるようにする。** 別の origin で動くブラウザの
   * クライアントは、既定では応答のヘッダをほとんど読めない。隠れると、401 が
   * 届いてもサインインの入口が分からないままになる。
   */
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
};

/**
 * Worker が返す応答に必ず付けるヘッダー（#428）。静的ページは public/_headers が付けるが、Worker が返す応答
 * （/mcp・/health・/whereami・/.well-known/*・/reports など）には届かない。
 * - nosniff: ブラウザに中身から種類を推測させない
 * - HSTS: 静的ページを一度も開かずに /mcp だけ使うクライアントにも届ける。サブドメインは持っていないので
 *   includeSubDomains・preload は付けない（#168。外すのに何か月もかかる）
 */
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
};

/**
 * 応答にヘッダーを足す。**作り直して足す**（Response.redirect や fetch で受けた応答はヘッダーを変えられない）。
 * 本文は流れのまま渡すので、/mcp の SSE も途中で溜めない。
 */
function withSecurityHeaders(response: Response): Response {
  const secured = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) secured.headers.set(name, value);
  return secured;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withSecurityHeaders(await route(request, env, ctx));
  },
};

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  /*
   * http で来たら https へ送る（#168）。送らないと、認可のメタデータが http の URL を
   * 案内してしまう。POST は 301 だと GET に変わるので 308 にする。静的ページは Worker より
   * 先に返るので、ゾーンの「Always Use HTTPS」で送る（docs/development/web-pages.md）。
   *
   * **Cloudflare が付ける X-Forwarded-Proto で見る。** `wrangler dev` は URL と Host を routes の
   * ホスト名（http://iekeiramen.com）に書き換えて渡し、返した Location は localhost に戻すので、
   * URL で見ると手元で http://localhost へ送り続けた。手元にはこのヘッダが無い。
   */
  if (request.headers.get("X-Forwarded-Proto") === "http") {
    url.protocol = "https:";
    const safe = request.method === "GET" || request.method === "HEAD";
    return Response.redirect(url.toString(), safe ? 301 : 308);
  }
  const origin = url.origin;

  if (url.pathname === "/reports") return handleReport(request, env);
  if (url.pathname === FEEDBACK_PATH) return handleFeedback(request, env);
  if (url.pathname === MAP_TILES_PATH) return serveMapTiles(request, env.MAP_TILES);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (url.pathname === "/health") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  // 接続元のおおよその位置を返す。
  // stdio で動くローカルサーバーには HTTP リクエストが無く、Cloudflare が付ける
  // 位置情報を読めないため、ここへ問い合わせて代わりに取得する。
  if (url.pathname === "/whereami") {
    const cf = (request as { cf?: Record<string, unknown> }).cf;
    return new Response(
      JSON.stringify({
        latitude: cf?.latitude ?? null,
        longitude: cf?.longitude ?? null,
        city: cf?.city ?? null,
        region: cf?.region ?? null,
      }),
      { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  }

  /*
   * 401 が指す先（資源メタデータ）。**ライブラリを通さない**——認可サーバー側の
   * 文書とは持ち主が違い、こちらは KV が無くても返せる。
   */
  if (isResourceMetadataPath(url.pathname)) return resourceMetadata(origin, CORS_HEADERS);

  // 文字列だけを返す（JSON にしない。OpenAI の指定）。入れていなければ素の 404 のまま。
  if (url.pathname === "/.well-known/openai-apps-challenge" && env.OPENAI_APPS_CHALLENGE) {
    return new Response(env.OPENAI_APPS_CHALLENGE.trim(), {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  /*
   * 認可サーバーに任せる道。**`/authorize` は含めない**——そこは Google へ
   * 送り出す入口で、こちらが持つ。
   *
   * **KV が無い環境では触らせない。** 認可サーバーは `cloudflare:workers` を
   * 取り込むので、Node で動かしている手元の開発サーバーでは読み込み自体が
   * 失敗し、**プロセスごと落ちる**（ESM ローダの失敗は try/catch で拾えない）。
   * 手元で会員機能を試すときは wrangler（`npm run dev:worker`）を使う。
   */
  if (isSignInPath(url.pathname)) {
    if (!env.OAUTH_KV) {
      return new Response("この環境ではサインインを使えません（wrangler で起動してください）", {
        status: 501,
        headers: CORS_HEADERS,
      });
    }
    if (url.pathname === "/register" && request.method === "POST") {
      const limited = await signInLimited(
        request,
        "register",
        env.REGISTER_LIMITER,
        env.SIGN_IN_GATE,
      );
      if (limited) return limited;
    }
    // 許可画面を開くたびに認可ライブラリが KV へ控えを書く（beginConsent）。許可・拒否（POST）は
    // 開いた画面の控えが無いと進めないので、数えるのは開いた回数だけでよい。
    if (url.pathname === "/authorize" && request.method === "GET") {
      const limited = await signInLimited(
        request,
        "authorize",
        env.AUTHORIZE_LIMITER,
        env.SIGN_IN_GATE,
      );
      if (limited) return limited;
    }
    if (isOAuthPath(url.pathname)) return handleOAuth(request, env, ctx, origin);
    if (url.pathname === "/authorize") return startSignIn(request, env, origin);
    return finishSignIn(request, env, origin);
  }

  if (url.pathname !== "/mcp") return notFound(request, url, env);

  /*
   * 誰のリクエストか。**無ければ匿名**で、そのまま通す。
   * ここで止めると、検索しに来ただけの人にサインインを強いることになる。
   */
  const visitor = await visitorOf(request, env, origin);

  /*
   * **本文を先に読んで、401 にするか決める。** tool の中からは HTTP の状態を
   * 決められないので、サインインが要る tool はここで止める。ChatGPT はこの
   * 401 を見て「アクセス権を更新」を出す（疎通試験で実測済み）。
   *
   * **読むのは複製から。POST だけ。** 元の Request をそのまま先へ渡すため。
   * 作り直すと Cloudflare が付ける `request.cf` が落ち、位置を渡さないホスト
   * から呼ばれた `find-nearby-iekei-ramen` が現在地を見失う（実測: /whereami が
   * Saitama を返す状況で origin が null になった）。GET / DELETE は本文が
   * 空なので読まない。
   *
   * **読むのは上限（MCP_BODY_MAX）まで**（#429）。`Content-Length` は信用せず、読みながら数える。
   * 超えたら元の本文は読まずに 413 で断る（JSON にもしない）。
   */
  const raw =
    request.method === "POST" ? await readLimited(request.clone().body, MCP_BODY_MAX) : null;
  if (request.method === "POST" && raw === null)
    return Response.json(
      {
        jsonrpc: "2.0",
        error: { code: -32600, message: `本文が大きすぎます（${MCP_BODY_MAX / 1024} KiB まで）` },
        id: null,
      },
      { status: 413, headers: CORS_HEADERS },
    );
  // 401 にも CORS を付ける。付けないとブラウザが応答ごと捨て、クライアントには
  // 「通信に失敗した」としか見えない（サインインが始まらない）。
  if (!visitor && raw !== null && needsSignIn(raw)) return signInChallenge(origin, CORS_HEADERS);

  const { GEOCODE_LIMITER: limiter, GEOCODE_GATE: gate } = env;
  return serveMcp(request, {
    visitor,
    visits: env.VISITS ? d1Visits(env.VISITS) : undefined,
    /*
     * **KV には置かない**（#427）。KV の書き込みの枠はアカウントで 1 つで、キャッシュに無い地名を
     * 引くたびに書くと、サインインの枠を食う。Cache API には書き込みの枠が無い。消えても問い合わせ直すだけ。
     */
    geocodeCache: geocodeCacheStore(origin),
    // 接続元ごとの連打止め。1 人が列を埋めて、他の人を待たせ続けないように。
    allowGeocode: limiter
      ? async () =>
          (await limiter.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" }))
            .success
      : undefined,
    // 全体の「1 秒 1 回」。送るのは列（Durable Object）自身。
    nominatim: gate
      ? (target, init) => gate.get(gate.idFromName("nominatim")).fetch(target, init)
      : undefined,
    /*
     * 使われているかを数える。**SDK が引数を検査して受け付けた呼び出しだけ**が
     * ここへ来る（引数が足りない・壊れた呼び出しは数えない）。401 を返した呼び出しは
     * 上で止めているので来ない——匿名でスタンプを押そうとしただけでは、まだ
     * 使われていない。書くのは tool 名とサインインの有無だけ（server/lib/usage.ts）。
     */
    onToolCall: (name, args) => recordUsage(env.USAGE, usageEvent(name, args, Boolean(visitor))),
  });
}

/**
 * MCP の応答を作る。**誰として実行するかは呼ぶ側が決める。**
 *
 * 手元の開発サーバー（main.ts）は、ここへ偽のサインイン済み利用者を渡して
 * 会員機能の画面を出す。**その道を上の fetch に入れないこと**——環境変数
 * ひとつで認証を迂回できる口を、本番に出る側へ置くことになる。
 */
export async function serveMcp(request: Request, deps: ServerDeps): Promise<Response> {
  // ステートレスなので、リクエストごとにサーバーとトランスポートを作る。
  const server = createServer(deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    /*
     * **SSE ではなく JSON で返す（#170）。** Cloudflare は text/event-stream を圧縮しない。
     * 会話の中の画面の HTML（約 730KB）が素のまま届いていた（JSON なら br で約 180KB）。
     * 進捗・ログ・elicitation など、途中で流すものは送っていないので SSE は要らない。
     */
    enableJsonResponse: true,
  });

  try {
    await server.connect(transport);
    /*
     * **受け取った Request をそのまま渡す。作り直さない。**
     * 作り直すと `request.cf`（Cloudflare が付ける接続元の位置）が落ちる。
     * 401 の判定に要る本文は、呼ぶ側が複製から読んでいる。
     */
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    console.error("MCP error:", error);
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  }
}
