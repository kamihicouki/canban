# Chrome Web Store のテスト版
`main` は非公開の Canban BETA、`production` は既存の正式版に対応します。2件は別のストア項目・拡張 ID です。Chrome for Testing は CI の実行環境で、配布先には使いません。

## 初回に必要な設定
1. GitHub Actions の **Chrome Web Store BETA** を `main` で実行し、`package` を選択します。成果物の `canban-beta-web-store.zip` を新しいストア項目として [Developer Dashboard](https://chrome.google.com/webstore/devconsole) に登録します。既存の正式版にアップロードしないでください。
2. 名前を **Canban BETA** とし、掲載説明にも **THIS EXTENSION IS FOR BETA TESTING** を明記します。Distribution を **Private** にしてテスターを指定し、ダッシュボードから審査を申請します。[公式手順](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution#publish_a_test_version)。
3. 2回目以降の下書きアップロード用に GitHub の `chrome-web-store-beta` 環境を作成します。保護ルールで `main` と承認者に限定します。環境変数には `CWS_BETA_EXTENSION_ID`、`CWS_PRODUCTION_EXTENSION_ID`、`CWS_BETA_PUBLISHER_ID`、秘密には `CWS_BETA_CLIENT_ID`、`CWS_BETA_CLIENT_SECRET`、`CWS_BETA_REFRESH_TOKEN` を登録します。既存の `chrome-web-store` 環境は変更しません。Google が管理項目を分けられる場合は、BETAだけを管理できる認証主体を使用してください。

## Mac の接続
ストアから Canban BETA を入れ、`chrome://extensions` から BETA の ID を確認します。対応する `main` の安全な取得先で、まず `node scripts/install-chrome-native-host.mjs --beta --dry-run --extension-id <BETAのID>` を実行し、許可先が BETA だけであることを確認します。続いて `--dry-run` を外して登録します。BETA 専用の Native Messaging Host（`com.kamihicouki.canban_beta`）と `~/.canban-beta` を使用するため、正式版ホストとボードDBを置き換えません。Native Host の更新は、拡張とは別に管理します。エージェント本人のデスクトップ操作を行う場合は、BETA であっても別途テスト用アカウント・セッションを使用してください。

## 以後の更新
新しいバージョンの `main` で workflow の `upload` を手動実行し、チェックサムと公開先を確認します。CI は ZIP のアップロードまでで止まります。ダッシュボードで対象と Private のままであることを確認してから審査に出してください。承認後、通常の Chrome がストア版を更新します。
