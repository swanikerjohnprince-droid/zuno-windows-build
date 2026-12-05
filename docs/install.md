# Installing Zuno

Zuno runs two ways: as a native app, and as a web app you install from a page. Which one
you want depends on the device. This page is the whole decision, in the order most people
need it.

---

## On a phone or tablet

### iPhone and iPad

1. Open **<https://zuno-dj.pages.dev/>** in **Safari**. Safari specifically — Chrome and
   Firefox on iOS can play the app but cannot install it.
2. Tap the **Share** button (the square with an arrow pointing up).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Zuno now opens from your home screen, full screen, with its own icon.

### Android

1. Open **<https://zuno-dj.pages.dev/>** in **Chrome**.
2. Tap **Install** on the banner at the top of the page — or the three-dot menu and
   **Install app**.
3. Zuno appears in your app drawer like any other app.

Some Android versions also offer the app as an APK on the
[releases page](https://github.com/swanikerjohnprince-droid/zuno-windows-build/releases)
(`Zuno-DJ-Android.apk`). That one is a native build: it carries its own playback engine and
does not need a browser. Like every other Android APK that does not come from the Play
Store, the first install needs **Settings → Security → Install unknown apps** for whichever
app you downloaded it with.

### What the installed web app needs

A browser cannot talk to YouTube Music by itself, so the app talks to a small **companion
server**. On a desktop, that server is the app itself. On a phone it has to be somewhere
else, and the app has to be told where:

- Open **Settings → Library → Companion server**.
- Enter the address, for example `https://zuno.example.com`, and the access key if the
  server asks for one.
- Tap **Test**, then **Save and reload**.

The address must start with `https://` when the app itself was loaded over `https://` —
browsers refuse to let a secure page fetch a plain `http://` address.

---

## On Windows, macOS or Linux

Download the newest file from
**[releases](https://github.com/swanikerjohnprince-droid/zuno-windows-build/releases)**:

| System | File | What to do |
| --- | --- | --- |
| Windows | `zuno-*-windows-x64.exe` | Run it. If SmartScreen appears, **More info → Run anyway**. |
| macOS (Apple silicon) | `zuno-*-macos-arm64.tar.gz` | Unpack, then right-click `zuno` → **Open** the first time. |
| macOS (Intel) | `zuno-*-macos-x64.tar.gz` | Same as above. |
| Linux | `zuno-*-linux-x64.tar.gz` | Unpack and run `./zuno`. Make it executable first if needed: `chmod +x zuno`. |

That one file is the whole app: the interface, the service worker and the companion server.
It opens your browser at `http://127.0.0.1:8787`, and the browser offers to install it as an
app. Nothing else has to be installed first — no Node, no folder to copy.

The server keeps your session, your downloads and your settings in `~/.zuno`, so the same
folder works across versions.

---

## Troubleshooting

**"Could not reach that address."** The companion server is not running, is on another
network, or the address has the wrong port. The default port is `8787`.

**The page loads but nothing plays.** The app has not found a server. Desktop: run the
one-file app. Phone: set the address under Settings → Library → Companion server.

**The address bar shows the app but there is no Install option.** Installing needs either
`localhost` or `https://`. A page served from a plain IP address on your home network is
neither, so it will play music but it cannot be installed.

**Updating.** An installed web app updates itself the next time it is opened with a
connection. The native builds check the releases page and say when a newer one exists.
