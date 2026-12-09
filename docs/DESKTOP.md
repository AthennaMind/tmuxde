## TmuxDE desktop app

Native window for an existing TmuxDE server. It uses the system webview, WKWebView on macOS, instead of a browser. macOS 13 or newer, Apple silicon or Intel. Linux and Windows come later.

The app holds no UI of its own. It opens the UI your server serves, so app and server never drift apart. Sessions and login work as in a browser.

## Why use it

- Cmd+W, Cmd+T, Cmd+N and Ctrl+Tab reach TmuxDE. A browser keeps them.
- Own window and Dock icon. No tabs, address bar or extensions.
- Cmd+Q quits like any Mac app.

## Install

Download `TmuxDE_<version>_macos_universal.dmg` from [releases](https://github.com/AthennaMind/tmuxde/releases). Open it and drag TmuxDE to Applications.

The app is signed with the project certificate, not with an Apple Developer ID, and is not notarized yet. macOS blocks the first launch. Open System Settings, then Privacy & Security, and choose Open Anyway. Or clear the download flag once:

```sh
xattr -dr com.apple.quarantine /Applications/TmuxDE.app
```

Later updates install from inside the app and need neither step.

Verify the image before opening it. Download `TmuxDE_macos_checksums.txt` and its `.sigstore.json` bundle from the same release:

```sh
VERSION=REPLACE_WITH_RELEASE_VERSION
grep "_macos_universal.dmg" TmuxDE_macos_checksums.txt | shasum -a 256 -c
cosign verify-blob TmuxDE_macos_checksums.txt \
  --bundle TmuxDE_macos_checksums.txt.sigstore.json \
  --certificate-identity "https://github.com/AthennaMind/tmuxde/.github/workflows/release.yml@refs/tags/v${VERSION}" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Connect

Enter the server address on the start page, for example `tmuxde.example.com` or `https://tmuxde.example.com:8443`. A bare host gets https. Plain http works only for `localhost`, because other plain addresses lose clipboard, microphone and encryption, same as in a browser.

The app checks `/health` first. An unreachable server or an untrusted certificate keeps you on the start page with the reason. Servers behind a private certificate authority need its root certificate trusted in Keychain Access.

The app reopens the last server on launch. Server, then Change Server, returns to the start page. Settings live in `~/Library/Application Support/TmuxDE/desktop.json`.

## Updates

TmuxDE, then Check for Updates, asks GitHub for the newest release. Settings, under Desktop app, has the same Check now button and a switch for automatic checks. Automatic checks run once a day and are off by default, so the app contacts nothing but your server until you turn them on.

A new version shows its number and three choices: Install and Restart, Release Notes and Not Now. Automatic checks also offer Skip This Version. Install downloads the app archive, checks its sha256 from the release checksum file, and confirms with codesign that the new app is signed by the project certificate. The app then quits, swaps itself with a backup and opens again. tmux sessions keep running on the server.

Updates need write access to the folder that holds TmuxDE.app, usually Applications. If macOS blocks the swap, the app opens with the old version and says so. Allow TmuxDE under System Settings, then Privacy & Security, then App Management, and check again.

## Signing

Releases are signed with a self-signed certificate, `TmuxDE Code Signing`. Its public half is `desktop/build/darwin/codesign.crt`; the private key lives only in the `MACOS_SIGN_P12` and `MACOS_SIGN_PASSWORD` repository secrets. A stable signature lets macOS keep permissions such as the microphone across updates. The app installs an update only when codesign finds this certificate on it.

Gatekeeper does not trust a self-signed certificate, so the first launch still needs Open Anyway. Updates arrive without the download flag, so Gatekeeper leaves them alone.

A new certificate makes installed apps reject updates signed with it. Ship one release that trusts both certificates before switching. The same applies to a Developer ID later.

## Title bar and settings

The macOS title bar is hidden by default. Tabs share the top row with the window buttons, and empty space in that row moves the window. A double click there zooms it. The app moves the window buttons to the middle of that row, as browsers do beside their tabs. Full screen keeps the standard macOS layout.

Turn the native title bar back on in TmuxDE Settings, under Desktop app, or with View, then Show Title Bar. The window reopens to apply it, and sessions keep running. The same Settings section shows the server, a Change server button, update controls and the app version.

Servers older than the desktop app keep the native title bar, since their UI cannot draw that row. The app checks for a `tmuxde-desktop` meta tag in the server page when it connects.

## Theme

The window follows the theme of the server UI, see [Themes](THEMES.md). After each theme change the page sends the app an `appearance` bridge message: the mode (`system`, `dark` or `light`), the scheme on screen and the page background as `#rrggbb`. The app takes it only from the server's main frame and refuses any other value. A color picker drag sends about five messages a second.

The app paints the window background in that color. For Dark or Light mode it sets the macOS window appearance to match, so the title bar and sheets follow. System mode sets none, so the window and the page keep following macOS.

The app keeps the last theme in `desktop.json` and writes the file only when it changes. The next window and the start page open in that theme. In System mode the start page follows macOS and uses the saved background only while macOS shows the saved scheme. Only the start page also takes its macOS appearance. A server page starts with none and sets it with its first message. A damaged value falls back to the dark default, and the rest of `desktop.json` still loads.

Older servers never send the message. The window keeps the last background it saw, or the dark default, and its macOS appearance follows the system, as the older UI expects. Older apps drop the message.

## Behavior

| Action | In the app |
| --- | --- |
| Link to another site, new tab link, Cmd+click | Opens in default browser |
| File download | Save panel, then the app fetches the sealed file and opens it, see [Downloads](#downloads) |
| Text export | Save panel |
| Dictation | Microphone prompt on first use |
| Cmd+R | Reloads when TmuxDE does not use the key |
| Cmd+Q | Quits |

Keybinding settings warn only about Cmd+Q in the app. The browser list also holds W, T and N.

## Downloads

Files leave the server sealed. The server and any proxy see only ciphertext.

1. The page opens the file on its machine over the encrypted machine channel. It gets a random file key and file ID. The server never sees the key.
2. The page sends the app a `download-sealed` bridge message: the server's `/file` URL with only `machine`, `id` and a short lived `ticket`, plus the file key, file ID, size and name.
3. The app checks the message, asks where to save and fetches the sealed bytes from that URL only. It follows no redirect.
4. The app opens each 64 KiB chunk with AES-256-GCM and writes the plain bytes to a hidden temporary file next to the chosen name. Each chunk is bound to the file ID, its index, the last chunk flag and the file size. A chunk out of order, a short or long stream or another file fails.
5. Only a complete file moves to the chosen name. Any failure deletes the temporary file, so neither sealed bytes nor part of the file stay behind.

Saved files get mode 0644, as browsers save them. A crash or forced quit can still leave a hidden `.tmuxde-download-<digits>` file. Each later save into that folder removes such regular files older than one hour, and nothing else.

The app waits at most 10 seconds to connect, 10 seconds for TLS and 30 seconds for the server's first answer. It sets no overall limit, so large downloads finish. Error dialogs and logs never show the `/file` URL or its ticket.

The file ID lives as long as the page connection that opened it. Keep the window on that server until the download ends. A file that changes on the server after the page opened it fails to download. Start the download again.

The page holds the file open until the app reports the end, then releases it. The transfer list then shows the download as saved, failed or cancelled.

The app refuses the old `download` message, which saved server bytes as they came.

The page knows an app takes `download-sealed` by the `Download/sealed` mark in its user agent, whatever the version. The settings answer of the app also carries `downloadSealed: true`. After each sealed download the app sends the page a `tmuxde:desktop-download` event with `fileId` and `status`: `saved`, `failed` or `cancelled`.

### App and server versions

The desktop app ships in the same release as the server. A server that seals files needs an app that opens them, and a new app no longer saves files from an older server.

| App | Server | Download |
| --- | --- | --- |
| Old | New | The page shows "Update the desktop app to download files". Old apps drop unknown bridge messages, so they never save sealed bytes |
| New | Old | "Download failed" with a hint to update the server |
| New | New | Works |

Update the app with TmuxDE, then Check for Updates, or from the disk image of the server's release.

## Build on a Mac

Personal builds run on the Mac itself. They are the only host build in this repository. Install Go from `desktop/go.mod` and Xcode command line tools, then from the repository root:

```sh
xcode-select --install
make desktop-mac VERSION=v0.0.0-local
open dist/desktop/TmuxDE.app
```

Dependencies come from `desktop/vendor`, so the build stays offline. `DESKTOP_TAGS='production,devtools'` enables Safari Web Inspector. `DESKTOP_SIGN` takes a codesign identity; the default `-` signs ad hoc for your Mac.

To sign personal builds like releases, import the project `.p12` into your login keychain once, then:

```sh
make desktop-mac VERSION=v0.0.0-local DESKTOP_SIGN='TmuxDE Code Signing'
```

macOS then treats personal and release builds as the same app, so permissions carry over. An ad hoc build asks for the microphone again when it changes.

On Linux, `make desktop-check` vets, lints and tests the macOS code in `server-dev`. It builds without cgo through the Wails purego backend, so no Mac is needed for checks.

## CI and releases

Pull requests that touch `desktop/` run `Desktop lint and tests` on Ubuntu and `Desktop macOS app` on a macOS runner. The macOS job signs with a throwaway certificate through the release signing steps, checks that the update archive keeps the signature, runs the update signature test against codesign and uploads a `TmuxDE-macos-ci` artifact for testing.

Release tags build a universal app, sign it with the project certificate, pack a disk image and an update archive, write `TmuxDE_macos_checksums.txt`, sign that file with cosign keyless signing and attach everything to the draft release.

Developer ID signing and notarization come later, once an Apple Developer account exists.
