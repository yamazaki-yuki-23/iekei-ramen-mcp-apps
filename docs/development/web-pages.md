# Web の静的ページと外向けの案内

## Web の静的ページ

`npm run dev:worker` を実行し、Wranglerが表示するURLの `/` を開く。
既存の3031・8080はそのまま使い、Wrangler用の空いているポートを使う。
`/mcp` は同じoriginのMCPエンドポイントで、認可・メタデータ・health・whereamiも
Workerが返す。`wrangler.jsonc` の `assets.run_worker_first` にその経路を並べている。

`npm run build:ui` はMCP用の単一HTMLを埋め込んだ後、`index.html` と
`src/features/search/main-web.tsx` を `dist/web/` にビルドする。CIと通常のデプロイも同じコマンドを使う。
Static Assetsはこのディレクトリだけを配信するので、MCPの埋め込みHTMLやソースは配信しない。
**Webの最初のJSに入れないもの**（#154）: MapLibre（地図を開くまで要らない。`ResultView.tsx` の
`React.lazy` で分け、結果を出した後の空き時間に先読みする）、zod（画面は報告の受付文
`src/utils/report-accepted.ts` だけを読む）。MCPクライアントは `src/features/search/components/WebConnection.tsx` の読み込み時に取りに行く。
未定義のURLには404を返し、MCPや認可の誤ったURLにWebのHTMLを返さない。ブラウザで開いた
（`Accept: text/html` の GET）存在しないページにだけ、`worker.ts` が `ASSETS` から `404.html` を
状態 404 で返す（#169。Worker があると `not_found_handling` は効かない）。`/.well-known/*` は除く。
`/assets/*`（名前に中身のハッシュが入る）だけを `public/_headers` で1年・`immutable` にする。
HTMLやハッシュの無いファイルは既定の `max-age=0` のまま（#153）。
トップの `#root` は画面1枚分を空けておく（`src/features/search/styles/main-web.css`）。JSより先に描かれる下のリンクが
押し下げられて CLS が 0.33 になっていた。接続できなかった画面（`data-connection="failed"`）は短いので空けない。つながった後の警告では空けたまま。
本番は#41の決定に従い `https://iekeiramen.com/`。workers.devは再開しない。
http で来たら https へ送る（#168）。Worker を通る経路（`run_worker_first`）は `worker.ts` が
GET/HEAD を 301・それ以外を 308 で送る（認可のメタデータが http の URL を案内しないように）。
静的ページは Worker より先に返るので、ゾーン `iekeiramen.com` の「SSL/TLS → エッジ証明書 →
Always Use HTTPS」をオンにして送る。HSTS は `public/_headers`（`includeSubDomains`・`preload` なし）。

静的ページには `public/_headers` で CSP と `frame-ancestors 'none'`（`X-Frame-Options: DENY`）を付ける（#268）。
読み込むのは自分の origin だけで、例外は地図（MapLibre）のワーカーとカメラの画像に要る `blob:`・`data:` と、
React と `/match/` のインラインのスタイルと、Cloudflare Web Analytics（`static.cloudflareinsights.com` の
スクリプトと `cloudflareinsights.com` への送信）。Web Analytics はエッジが差し込むので E2E には出ず、
許し忘れると本番だけ計測が消える（#268 で一度止めた）。**読み込み先を足したら CSP も足す。** vite preview は `_headers`
を読まないので、`e2e/csp.spec.ts` が `/*` の段のヘッダーを全部付けて主なページを開き、違反 0 件を確かめる。zod は eval を
試して違反を出すので、Web の入口の最初で `src/utils/zod-jitless.ts` を読み込む。会話の中（MCP Apps）の
画面はホストの枠で動き、`_headers` は効かない。

重ねる守りとして、静的ページには `X-Content-Type-Options: nosniff`・`Referrer-Policy: strict-origin-when-cross-origin`・
`Permissions-Policy` も付ける（#428）。`Permissions-Policy` は、使う機能（位置情報・カメラ・
コピー `clipboard-write`）だけを自分の origin に許し、ほかは閉じる。共有（`web-share`）は書かない（既定で自分の origin に
許されるので同じ）。**ブラウザの機能を新しく使うときは、ここを開ける**
（閉じたままだと黙って使えない。`e2e/csp.spec.ts` が許す・閉じるを見張る）。Worker が返す応答（`/mcp`・`/health`・
`/whereami`・`/.well-known/*`・`/reports` など）には `_headers` が届かないので、`server/worker.ts` が
`X-Content-Type-Options: nosniff` と HSTS（`max-age=31536000`、`includeSubDomains`・`preload` なし）を付ける。

## 検索エンジン向けの静的ページ

`npm run build:ui` の最後に `scripts/build/build-seo.ts` が `data/shops.json` から
都道府県・市区町村・店舗のHTML、`sitemap.xml`、`robots.txt`を `dist/web/` に生成する。
生成物はGitに入れず、データの補正がマージされれば次のビルドで更新される。
Web用Viteの出力を消す処理の後に生成し、WorkerのAPI経路は変更しない。

都道府県は `/area/kanagawa/` のような固定の英字、市区町村はその下の英字（`/area/aichi/nagoya/`、#341）。
市区町村の英字は、総務省の一覧（`data/municipalities.json`）の読みをヘボン式にしたもの（長音は書かない、
「市」「町」は付けない）。同じ県で同じ英字になるものだけ末尾を付ける（広島県の府中市 `fuchu-shi`・府中町 `fuchu-cho`）。
一覧の読みが拗音を大きい字で書いている分（本庄市「ホンジヨウシ」）は `municipalities.ts` の表で直す。
**英字の名前が無い市区町村にページが要るとビルドが止まる。** 前の日本語の URL（エンコード済み、末尾の `/` あり・なし）は
`build-seo.ts` が `dist/web/_redirects` に足した行で 301 にする。住所から区を推測せず、`shops.json` の `city` を使う。
店舗は `/shop/node-1774529495/` のように安定IDの `/` を `-` にしたURLを使う。
市区町村がない手動追加店も都道府県・店舗のページに載せる。

`candidate` の店舗には `noindex` を付け、sitemapから除く。判定の段階はページに出さない
（#144）。代わりに各ページの但し書きで「家系ではない店が混ざりうる」ことと、アプリの
「店舗情報を報告する」への道を案内する。RestaurantのJSON-LDは店名・住所・座標だけに
限り、評価・価格・営業情報を追加しない。各ページに推定の但し書きとOSMの出典を出す。
変更日時の根拠がないため、sitemapにビルド時刻を `lastmod` として載せない。
**店が全部 `candidate` の県・市区町村ページも `noindex` にし、sitemapから外す**（#155）。
未判定の店しか無い一覧は、検索に載せない店へのリンクだけの薄いページになる（実測: 61ページ）。
**市区町村ページは、未判定でない店が 2 軒未満なら `noindex` にし、sitemapから外す**（#169）。
1 軒だけのページは中身がその店のページとほぼ同じになる（実測: index する市区町村 149 → 53）。
県ページからのリンクは残す。
**系列のページ（`/chain/machida-shoten/` のような英字）は、店が 2 軒以上の系列だけ作る**（#309）。
**系列は `seo-pages.ts` のマスターの表（`CHAINS`）に明示して持つ**（#461、オーナーの方針 2026-12-05。「2 軒以上なら自動で系列」にはしない）。
1 行に 系列名・英字の名前（`slug`、#326。系列の公式サイトのドメイン・英字表記、無ければヘボン式）・条件（`kind`）・
公式の店舗一覧（`list`、① のとき）・系統（`lineage`）と根拠（`lineageBasis`）を持つ（#487）。
**系統は 9 つの見出し（吉村家系・王道家系・本牧家系・六角家系・武蔵家系・大輝家系・野中家系・壱系・ほかの系列）のどれか**で、
根拠は `official`（公式の記載。杉田家「吉村家直系」・王道家「王道家グループ」・麺家よし川）か `owner`（オーナーの判断、2026-12-06 に決めた）。
前は「公式に書いてあるときだけ」だったが、オーナーがオーナーの判断も根拠にしてよいと変えた。**推測では付けない。**
新しい系列は、オーナーが決めるまで「ほかの系列」に置く（必須の欄なので、書き忘れると型チェックで落ちる）。
系統は全国の一覧（`/area/`）の系列の段の小見出し（系列の無い系統は出さない）と、系列のページの軒数の札の横の 1 語にだけ出す。
都道府県のページ・店のページには出さない。家系図（親子の線）と店ごとの系統は作らない。
系列にする条件はどちらか: **① `official`** 公式が家系と名乗り、公式の店舗一覧がある／**② `brand`** 家系として扱うブランドの対応表
（`KNOWN_BRANDS`）に入っていて、アプリに 2 軒以上ある。両方に当たる系列は `both`（壱八家、#470）で、店は ① と同じく記録だけで決める。
**公式の一覧に無い店は `verified.json` で `unlisted` にする**（閉店の告知が無いので外さない）。`unlisted` の店は一覧には残り、系列のページには載らない。**新しい系列は、毎月の店舗データ確認で見つけたら表に 1 行足す。**
ページに ① と ② の違いは書かない（オーナーの方針）。一覧の上の一言は、どちらにも当てはまる「違う店を見つけたら、店のページから教えてください。」だけ。
**表に無い系列にページが要るとビルドが止まる**ので、`CHAINS` に足す。#309 で公開した日本語の URL（`/chain/%E7%94%BA…/`）は、
`build-seo.ts` が `dist/web/_redirects` に足した行で 301 にする（`_redirects` は届いたままのエンコード済みのパスと突き合わせる）。
店がどの系列に入るかは、**記録（`data/verified.json` の `basis: chain`・`status: open`）の `chain` が先**。① の系列は記録だけで決め、
`shops.json` の `brand`（店名からの推定）では決めない（記録と 25 軒食い違う。公式の一覧に無い同名の店を入れない、#361）。
② の系列だけ、記録の無い店を店名の対応表の照合（`matchBrand`）で拾う。中身は都道府県ごとの店のカードで、
`/area/` の「系列」の段から辿れる。系列の説明・歴史・味は書かない。
**開店・閉店のページ（`/new/`、#345）** は `data/verified.json` の記録から作る（手で書かない）。開店は `opened` のある記録、
閉店は `status: closed` の記録。月ごとに「開いた店」「閉じた店」の 2 つに分け、出来事の日付の新しい順に並べる。
**各行に日付は出さず、「開店」「閉店」だけにする。年月は月の見出しで示す**（#457、オーナーの方針「年月で統一して」2026-12-05）。
公式に日付が無い店で、確かめた日を出来事の日付のように見せないため。公式に開店日・閉店日がある店も同じ体裁にする。
**確かめた日と出典の文も書かない**（店のページの「この情報について」に任せる。閉店してページの無い店は行だけ）。
月は出来事の日付で決める（開店日・閉店日、無ければ記録の `checked`）。営業時間（`hours.checked`）を確かめ直しても動かない。
**開店前の店は載せない**（`opened` を持たない記録は出さない）。一覧の上の説明文は「公式の情報で開店・閉店を確かめた店です。」の
1 文だけで、開店前の店を載せないことと月の分け方は画面に書かない（#459、オーナーの判断 2026-12-05）。
閉店した店は押せないので、札ではなく細い線で区切った箇条にする。トップ・`/area/` から辿れる。トップの「〇月の開店・閉店」も同じ行を使う。
`/new/` に出すのは今月を含む直近 3 か月だけ（#358、`NEW_RECENT_MONTHS`）。それより前の月は `/new/YYYY-MM/` に出し、
`/new/` の下に新しい順のチップでつなぐ。月のページの URL は作った後で変えない。月ごとのページも sitemap に入れる。
月はビルドした日（UTC）で数えるので、月が替わってから main へのマージでビルドされるまで移らない。
**頼み方のページ（`/guide/`、#342）** は、アプリの「注文のしかた」（`OrderGuide.tsx`）と同じ源
`src/utils/order-guide.ts` から作る（但し書きの `ORDER_DISCLAIMER` も含む）。文言を `seo-pages.ts` に書き足さない。
`tests/seo-pages.test.ts` が源の値がページに出ているかを見るので、片方だけ直すと落ちる。店のページの「注文のしかたを見る」・
県のページの下・Web の「家系とは」からリンクする。中身は一般的な作法で、店ごとの決まり・味・評判は書かない。
市区町村と店舗のページには、見えている「◯◯の一覧」のリンクと同じ階層の `BreadcrumbList` を
付ける。系列と都道府県のページには、見えているパンくず（`seo-crumbs`）の先にそのページを足した道筋を付ける（#494。
系列は「系列 › 〇〇」、都道府県は「都道府県 › 〇〇県」）。どれも `breadcrumbs()` で作り、画面に無い情報は書かない。全ページの OGP はトップと同じ `og-card.png` を使い、文言は title と description に合わせる。
店のページの説明文は `shopDescription` が組み立てる（#382）。営業時間・電話は地図の記載がある店だけ、「公式の情報」は
確かめた記録（`status: open`）のリンクがある店だけに書く。ページに出ていないものを説明文に書かない。
トップ（`index.html`）の題名と説明文の「掲載 N 軒」は手で書かず、`%VITE_SHOP_COUNT%` を Vite が置き換える（#339）。
値は `vite.config.ts` が `data/shops.json` の件数から入れるので、`data:build` で軒数が変われば次のビルドで追従する。

アプリへのリンクは、URL の形で最初に開くものが決まる（`src/features/search/utils/web-entry.ts`）。

| URL                                               | 開くもの                                                                               |
| ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `/?prefecture=神奈川県&keyword=横浜市`            | 既存の匿名検索（`search-iekei-ramen`）                                                 |
| `/?prefecture=神奈川県`                           | その県の「迷ったら」（`decide-iekei-ramen`、#152）                                     |
| `/?prefecture=神奈川県&view=map`                  | その県の地図（`show-iekei-ramen-map`、県のページの主ボタン、#307）                     |
| `/?prefecture=神奈川県&keyword=横浜市&view=map`   | 市の店が入る範囲の地図（範囲はサーバーが店から作る。市区町村のページの主ボタン、#368） |
| `/?prefecture=神奈川県&keyword=横浜市&view=three` | 県の中の地名で「迷ったら」（市区町村のページの「3 軒に絞る」、#368）                   |
| `/?keyword=町田商店&view=three`                   | 系列名で近い 3 軒（`near: "auto"`。系列のページの「近くの〇〇を出す」、#368）          |
| `/`（引数なし）                                   | 「迷ったら」。接続元から推定した地域の 3 軒（#144・#152）                              |
| `/?three=node-1,way-2,node-3`                     | 共有された 3 軒（`decide-iekei-ramen` の `shared`、#344）                              |

不正な県・100文字を超えるキーワードはトップと同じ入口へ戻す。共有の URL（`three`）は店の ID だけを持ち、
**座標・現在地を入れない**（共有した人の居場所が分かる）。地図の範囲も URL の座標からは作らない（`view=map` の地名から、サーバーが店の位置で作る）。掲載の店の ID の形（`src/utils/shop-id.ts`）で 1〜3 つ・重なり無しのときだけ
受け取り、ほかは同じくトップの入口へ。載っていない・閉じた店の ID はサーバーが捨て、1 つも残らなければトップと同じ 3 軒を出す。市区町村・店名は既存の部分一致検索なので、同名の店舗も
結果に含まれる場合がある。

アイコンは大きさで描き分ける（#130）。タブ・検索結果（16〜96px）は `public/favicon.svg`
（看板の黄に海苔3枚。ロゴのピンと丼は16pxで潰れるため）、ホーム画面・ディレクトリ用は
`scripts/assets/icons/logo-icon.svg`（ロゴそのもの）が正本。`node scripts/assets/render-favicon.ts` で
96pxのPNG・180pxのホーム画面用PNG・512pxのディレクトリ用PNG（`icon-512.png`）を作る。
OGPは `scripts/assets/og-card.svg` が正本で、`node scripts/assets/render-og-card.ts` で作る。
再生成にはPlaywrightのChromiumが必要。通常のCIではコミット済み画像を配信する。

Search Consoleの所有権は2026-10-04に確認済み。DNSのTXTレコードを消さない。
ページ公開後、オーナーがドメイン `iekeiramen.com` の「サイトマップ」で
`https://iekeiramen.com/sitemap.xml` を送信し、送信日をissueに残す。

## プライバシーポリシーと利用規約（`/privacy`・`/terms`、#198）

正本は `docs/legal/*.md`。`npm run build:ui` の最後に `scripts/build/build-seo.ts` が `legalPages`（`scripts/build/seo-pages.ts`）で
`dist/web/privacy.html`・`terms.html` を作る（静的アセットが `/privacy`・`/terms` で返す）。`【` が残っているとビルドが止まる。
Web のすべてのページの下と `/connect` のフッターに 2 つへのリンクを出す（`src/utils/legal-links.ts`）。
**保存するもの・外部に送る先・端末に残すものを変えたら、規約も直す**（直す箇所の表は [docs/legal/README.md](../legal/README.md)）。

## ChatGPT のディレクトリへの申請（#47）

申請は ZIP のアップロード（platform.openai.com/plugins）。中身の正本は `submission/chatgpt/`（`plugin.json`・`mcp.json`・
`assets/logo.png`）で、`npm run submission:chatgpt` が `dist/iekei-ramen-chatgpt.zip` を作る。上限と形は
`tests/chatgpt-submission.test.ts` が見る（公式: developers.openai.com/plugins/deploy/submission）。
**審査用のアカウント・審査の方へのメモ・動画の URL は ZIP に入れず、申請画面で入れる**（ZIP に入れると拒否される）。
掲載の文・画像・tool を変えたら ZIP を作り直して上げ直す（MCP サーバーの変更は OpenAI が毎日読み直す）。

ドメインの確認は `/.well-known/openai-apps-challenge` が、Worker の Secret `OPENAI_APPS_CHALLENGE` の文字列だけを
`text/plain` で返す（`worker.ts`）。申請画面で受け取った文字列を、Cloudflare のダッシュボード（Workers → `iekei-ramen-mcp` →
設定 → 変数とシークレット → 追加、種類は「シークレット」）に入れれば、デプロイ無しで返る。vars に書くと CI のデプロイで上書きされる。

## チャットへの接続案内

チャットへの接続案内は `public/connect.html` を `/connect` で配信する。
トップの静的ナビゲーションからリンクし、MCPの `/mcp` は変更しない。
登録URLのコピーは `public/connect.js`。Clipboard APIを使えない場合は入力欄を
選択して手動コピーを案内する。JavaScriptが無効でもURLと説明を読める。
ホストへの追加手順は実機で確認してから載せ、確認日をissueに残す。
検索用の接続は「認証なし」を先に案内する。訪問記録を使う人向けのOAuth接続は
別の手順にし、検索を始める段階でGoogleへのサインインを要求しない。
Claudeの本番URL追加は未確認であることをページにも明記する。

## 看板の書体（#301）

トップの一言の看板だけ、Dela Gothic One（OFL）を使う。全体は 2.5MB あるので、一言に使う字だけを切り出した
`public/fonts/dela-gothic-one-catch.woff2`（2.8KB）を置いている。ライセンスは同じ場所の `dela-gothic-one-OFL.txt`。

- **一言（`PromiseHero` の文字）を変えたら、切り出し直す。** 入っていない字は端末の書体で描かれ、1 文字だけ形が変わる
- 読み込みは `main-web.css` の `@font-face`（`font-display: optional`）と、`index.html` の preload。間に合わなければ
  端末の書体のまま描き、あとから入れ替えない（ずれを出さない）
- npm の依存は足さない。切り出しは手元で 1 回だけ行う

```bash
curl -sLO https://github.com/google/fonts/raw/main/ofl/delagothicone/DelaGothicOne-Regular.ttf
uvx --from 'fonttools[woff]' pyftsubset DelaGothicOne-Regular.ttf \
  --text="近くに、まだ知らない家系がある。" --flavor=woff2 --layout-features='*' --no-hinting \
  --output-file=public/fonts/dela-gothic-one-catch.woff2
```
