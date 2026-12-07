# J-HIPHOP Playlist Maker

Spotify から J-HIPHOP の曲を探して、自分のアカウントにプレイリストを作る個人用 Web アプリです。
HTML / CSS / JavaScript だけで動きます(サーバー不要、Client Secret 不要の PKCE 認証)。

## 機能
- ジャンルタグ(`japanese hip hop`、`j-rap` など)で曲を検索。ジャンルは追加・削除が可能
- リリース年、キーワード、曲数、1アーティストあたりの上限で絞り込み
- ランダムに選ぶモード(毎回違う曲が出る)
- 曲ごとの試聴(Spotify 埋め込みプレーヤー)と選択・解除
- 選んだ曲でプレイリストを作成(非公開/公開)

## セットアップ
1. GitHub Pages を有効にする(Settings → Pages → Branch: `main` / `(root)`)
   - 公開URLは `https://<ユーザー名>.github.io/<リポジトリ名>/` になります
2. [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) で「Create app」
   - **Redirect URIs** に手順1の公開URLを登録します(末尾の `/` まで完全一致)
   - 「Which API/SDKs are you planning to use?」では **Web API** にチェックを入れます
3. 作成したアプリの **Client ID** をコピーします
4. 公開URLを開き、Client ID を入力して保存し、「Spotifyでログイン」を押します

## 注意
- Spotify の開発モードのアプリなので、使えるのはダッシュボードに登録したユーザー(ご自身)だけです。
- ジャンルの判定は Spotify がアーティストに付けているタグに基づきます。曲によっては漏れや混入があります。
- ローカルで試す場合は `python3 -m http.server 8000` を実行し、`http://127.0.0.1:8000/` を Redirect URI にも登録してください(`localhost` は使えません)。
