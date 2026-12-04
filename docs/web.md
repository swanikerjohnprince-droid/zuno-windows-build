# Running Zuno in the browser

The desktop app is a Tauri program: a React frontend, a Rust backend, and a system audio
device. The web build keeps the frontend and replaces the other two.

This document says what changed, what it costs, and how to put it somewhere that costs
nothing.

---

## The shape of it

```
  the browser ──────── the static bundle ────────┐
      │                                            │
      │  fetch("/__zuno/ipc")                     │  (same origin)
      ▼                                            ▼
  the page  ────────── the companion server ───────┘
                        (Node, no dependencies)
                            │
                            ├── YouTube's API
                            ├── the label's MP3s
                            ├── the offline store
                            ├── Discord's presence
                            └── Last.fm's scrobbling
```

The frontend is an ordinary static bundle. The companion server is a single Node file
with no dependencies at all: `node server/index.mjs`.

Both of them can travel together. The whole thing — the bundle, the worker and the
server — can be built into one executable, which is what the project's releases hold:
a person downloads one file, runs it, and the app opens in their browser with the
server already behind it. Nothing is hosted for that to work.

### Why a server is needed at all

Three things in the app cannot happen in a browser:

1. **YouTube's API.** The browser sends a preflight request before a cross-origin POST.
   YouTube answers it with a 403 and no `Access-Control-Allow-Origin` header, so the
   request never leaves. A server can make the same call and send the answer on.

2. **The audio URLs are bound to the machine that fetched them.** A signed
   `googlevideo` URL carries an `ip=` parameter, and the signature covers it. Fetching
   the URL from one machine and playing the bytes on another gets a 403. So the server
   downloads the bytes and serves them back itself, and the machine that *fetches* the
   audio does not have to be the machine that *plays* it — the server has to be the one
   that does both.

3. **Discord's presence and Last.fm's scrobbling.** Discord wants a local socket; Last.fm
   wants a signed request.

The browser keeps the parts it is better at: decoding audio with the Web Audio API,
caching in IndexedDB, and reading local files through the File System Access API.

### What it costs

Nothing, if the server runs on the machine that plays the music — which is where it is
happiest, because the IP binding then needs no thought at all.

The frontend is a static bundle, so it can live on any free static host. If you would
rather not run the server at all, put the frontend and the server on the same free
host — but then the audio is fetched from that host's IP, and the URLs are signed for
*your* IP, so the audio will not play. **The server has to be the one that fetches the
audio**, and the simplest way to guarantee that is to run it where the music plays.

---

## Running it locally

```sh
npm install
npm run web
```

That builds the bundle if it is out of date, starts the companion server, and serves
everything on <http://127.0.0.1:8787>.

The pieces can also be run on their own:

| Command | What it does |
| --- | --- |
| `npm run web` | Build if needed, start the server, serve the app |
| `npm run web:server` | Start the companion server only, in the foreground |
| `npm run web:start` | Start the companion server in the background, detached from the terminal |
| `npm run web:stop` | Stop the background server |
| `npm run web:status` | Say whether the background server is running |
| `npm run web:build` | Build the bundle only |
| `npm run web:dev` | The Vite dev server, proxying `/__zuno` to the companion server |

The background server is the one to use for an installed app. A browser tab is not a
good place to keep the backend: closing the tab should not close the server, and the
server should outlive the terminal that started it. `npm run web:start` detaches it and
writes its process id to `.zuno-data/server.pid`, which `npm run web:stop` uses to shut
it down again — along with anything it opened, so a sign-in browser does not outlive the
server that launched it.

The server takes two environment variables:

| Variable | Default | What it means |
| --- | --- | --- |
| `ZUNO_HOST` | `127.0.0.1` | The address to listen on |
| `ZUNO_PORT` | `8787` | The port to listen on |

To let another machine on the network reach it, set `ZUNO_HOST=0.0.0.0`. Be careful
with that: the server has no authentication, and anyone who can reach it can sign in to
your YouTube account as you.

### The browser the sign-in opens

Signing in opens a real browser window, because that is the only way to get a session the
app can use. It is closed again when the sign-in ends — both when it succeeds and when it
times out.

Closing it means more than closing the window. A browser is a parent and a few dozen
renderers, and killing only the parent leaves the rest running; and its profile — a
disposable user data directory, around a hundred megabytes — cannot be deleted while
anything still holds a file in it. So the whole tree is killed, the profile is removed
with retries, and anything still holding it is found by its command line and killed
there. A sign-in that did not clean up after itself left a whole browser behind every
time, which is how a single afternoon of trying to sign in filled the disk.

---

## Installing it as an app

There are two ways to get the app, and they are the same app.

### Downloading it — one file, nothing hosted

The whole thing — the web bundle, the service worker, the companion server — is built
into a single executable. A person downloads it from the project's releases, runs it,
and the app opens in their browser at `127.0.0.1:8787`, with the server already behind
it.

Nothing is hosted for that to work, and nothing has to be installed: there is no Node
to put on the machine, no folder to copy, and no address to type in. The server runs
on the machine the app runs on, which is the only place it can — the signed audio URLs
are bound to the address that fetched them, so a server somewhere else could not hand
its own audio to this browser.

The releases are at
<https://github.com/swanikerjohnprince-droid/zuno-windows-build/releases>.

| | |
| --- | --- |
| Windows | `zuno-*-windows-x64.exe` — about 90 MB. Windows may ask you to confirm the file is safe, because it is not signed |
| macOS | `zuno-*-macos-*.tar.gz` — unpack it, then right-click `zuno` and choose *Open* the first time; it is not notarised |
| Linux | `zuno-*-linux-*.tar.gz` — unpack it and run `./zuno` |

The app's own state — the YouTube Music session, the tracks downloaded for offline
play, the settings — is kept in the person's home folder, in `.zuno`, so it survives
the app being moved or deleted.

There is a second download for anyone who would rather read the server than run a
ninety-megabyte binary: `zuno-*-portable.tar.gz`, which is the app and its server in
a folder, in plain files you can open and read. It needs Node.js on the machine, and
nothing else — the server itself has no dependencies at all.

Because the page is served from `127.0.0.1`, it is a secure origin, and the browser
offers to install it as an app of its own: a window with no address bar, its own icon
in the taskbar or dock, and the same service worker doing its work offline. It is the
web app, running on your own machine.

To build it yourself:

```sh
npm run web:build
npm run web:build-single   # the one-file app
npm run web:pack           # the app in a folder, in plain files
```

That writes `release/zuno-<version>-<platform>-<arch>`. The build is in
`scripts/build-single-file.mjs`; it bundles the server into one file with esbuild,
puts the web bundle inside it as assets, and attaches the whole thing to a copy of
Node's own executable. The folder version is in `scripts/pack.mjs`.

### On a phone

A phone is the one place the one-file app does not go. There is no way to run a Node
executable on iOS, and the Android ones are built against a different C library than
Termux provides.

A phone does not need one, though. The hosted page installs from the browser — *Add to
Home Screen* on iOS, *Install app* on Android — and the server it talks to can be
anywhere: a server in the cloud, or a computer on the same Wi-Fi running the one-file
app with `ZUNO_HOST=0.0.0.0`.

One thing to know about that last arrangement: a page served from
`http://192.168.1.20:8787` is not a secure origin, so the browser will not register the
service worker or offer to install it there. The app still works — it just is not an
installed app, and it needs the network. The hosted page over `https` is the one that
installs.

### Hosting it — the page on someone else's server

The web build is a PWA. Chrome and Edge offer "Install" in the address bar; Safari
offers "Add to Dock" on the share sheet.

A hosted copy is deployed to Cloudflare Pages from this repository on every push to
`main`:

**<https://zuno-dj.pages.dev/>**

There are two more, publishing the same bundle: GitHub Pages at
<https://swanikerjohnprince-droid.github.io/zuno-windows-build/> and Netlify at
<https://zuno-dj.netlify.app/>.

A hosted page needs a companion server somewhere. It finds one on the machine it is
running on, and there is one in the cloud as well — see
[Running the server somewhere else](#running-the-server-somewhere-else).

The service worker caches the app's shell — the page, the bundles and the icons — so the
app opens with no network at all. What it deliberately does not cache is the companion
server's traffic: a cached copy of a track would be a stale copy of a track.

A page load is the one request the app cannot do without, so the worker asks the network
first and gives it four seconds. If the network does not answer in that time — or answers
with nothing at all — the cached shell is used instead, and the app opens anyway. The
bundles carry hashed names, so a given name always means the same bytes and the worker
has nothing to refresh; the files that do change, the manifest and the icons, are
rewritten by each build, and each build installs a fresh cache.

For the install to be offered, the page has to be served over `https://` (or
`http://localhost`). `http://127.0.0.1` counts as a secure origin.

### When the companion server is not there

The browser build starts without the companion server and stays usable: the shell loads,
the settings open, the downloaded tracks are still there. What it cannot do is talk to
YouTube Music or to the labels, because that is what the server is for.

It says so in a toast in the corner rather than in a dialog. A dialog would be wrong
here: `window.alert` stops every script in the page until it is dismissed, so a browser
that opened with an alert on top of it would look frozen — and an installed app opened
from the home screen has no obvious way past a dialog that appears before the first
paint.

---

## Hosting the frontend for free

The bundle in `dist/` is the whole frontend. Build it and upload it:

```sh
npm run web:build
```

Then point any static host at `dist/`.

This repository publishes the bundle to three hosts at once, one workflow each, all
three triggered by a push to `main`:

| Host | Address | Workflow |
| --- | --- | --- |
| Cloudflare Pages | <https://zuno-dj.pages.dev/> | `.github/workflows/cloudflare-pages.yml` |
| GitHub Pages | <https://swanikerjohnprince-droid.github.io/zuno-windows-build/> | `.github/workflows/pages.yml` |
| Netlify | <https://zuno-dj.netlify.app/> | `.github/workflows/netlify-pages.yml` |

They are the same bytes at the same paths, and each one is a copy that can be lost
without losing the others. The service worker caches the shell on whichever host the
app was installed from, so an installed copy keeps working even if that host goes away.

### Cloudflare Pages

Free, unlimited bandwidth, and the shortest path. The free plan gives you 500 builds a
month, 20,000 files a site, and a 25 MiB ceiling on any one asset — the bundle is well
inside all three, and static asset requests are not metered.

The bundle is built on the runner and Wrangler uploads it, so the deployed bytes are
the bytes that were tested.

The deploy needs two repository secrets:

| Secret | Where it comes from |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | A token with **Account → Cloudflare Pages → Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | The account id, on the dashboard's Zone Overview page |

```sh
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
```

Without them the workflow still builds the bundle and still passes — it says in the job
summary that it had nowhere to publish to. A fork without the secrets should not show a
red X.

To publish by hand instead:

```sh
npx wrangler login
npx wrangler pages project create zuno-dj --production-branch main
npm run web:deploy:cf
```

You get a `*.pages.dev` address with a certificate already on it, which is what the
service worker needs — it only runs on a secure origin.

### GitHub Pages

Free for public repositories, with a soft cap of 100 GB of traffic a month and a 1 GB
ceiling on the published site. A deploy that takes longer than ten minutes is killed,
which is not a risk here — the build takes about twenty seconds.

The site is served from a subpath — `https://<user>.github.io/<repo>/` — and the web
build is built for that: the asset paths, the service worker's scope and the manifest's
paths are all relative, so the same bundle works at the root of a domain or under a
subpath. `npm run web:build` is all it takes to put the bundle somewhere else.

There is no `404.html` to add: the app has no client-side routes, so every path it
opens is the one it was served.

### Netlify

The same direct-upload arrangement: the bundle is built on the runner and Netlify's CLI
uploads it. The deploy needs two repository secrets:

| Secret | Where it comes from |
| --- | --- |
| `NETLIFY_AUTH_TOKEN` | A personal access token, from **Applications → Personal access tokens** |
| `NETLIFY_SITE_ID` | The project id, from the project's settings |

```sh
gh secret set NETLIFY_AUTH_TOKEN
gh secret set NETLIFY_SITE_ID
```

To publish by hand instead:

```sh
export NETLIFY_AUTH_TOKEN=...
export NETLIFY_SITE_ID=...
npm run web:deploy:nf
```

`netlify.toml` already says how to build the bundle and where it goes, so connecting
the repository to Netlify's own Git integration works without any further setting.

#### A site made through the API asks visitors to log in

A site created through the API comes up with Netlify's SSO login switched on. Every
visitor then gets a login page instead of the app, and the address answers `401` with
a script that redirects to `app.netlify.com/edge-access`.

Turn it off on the site:

```sh
curl -X PUT "https://api.netlify.com/api/v1/sites/$NETLIFY_SITE_ID" \
  -H "Authorization: Bearer $NETLIFY_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sso_login": false}'
```

It is a setting on the site, not on a deploy, so it stays off for every later deploy.

One thing Netlify adds on its own: a small performance overlay script, injected into
every page it serves. It is harmless, and the site is free, but it is a third-party
script in an otherwise self-contained app — and it cannot be turned off from the API,
only from the dashboard.

Netlify's free tier is the weakest of the bunch: it is credit-based now, 300 credits a
month, and bandwidth costs 20 credits a gigabyte — so about 15 GB a month before the
site stops being free. For a bundle of a few hundred kilobytes that is plenty, but it
is a metered plan where Cloudflare's is not.

### Content types

`public/_headers` tells Cloudflare Pages and Netlify to serve the manifest as
`application/manifest+json` and the service worker with `no-cache`. A host that does
not know the `.webmanifest` extension serves it as `application/octet-stream`, and
while Chrome tolerates that, the install prompt is not offered as readily.

### Other hosts

Vercel (static), GitLab Pages and Render's static sites all work the same way: build
command `npm run web:build`, output directory `dist`. A rewrite rule that sends every
path to `/index.html` is harmless, though the app has no paths of its own.

---

## Pointing the app at the server

When the frontend and the server are on the same origin, there is nothing to configure:
the page asks for `/__zuno/ipc` and the server answers.

When the frontend is hosted elsewhere, the page has to be told where the server is. It
finds it by itself in the common case — it tries the same origin, then
`http://127.0.0.1:8787` — and remembers the answer. Three ways to say it explicitly:

| Where | How |
| --- | --- |
| The link | `https://your-app.pages.dev/?server=http://127.0.0.1:8787` |
| The browser | `localStorage.setItem("zuno.server.base", "http://127.0.0.1:8787")` |
| The page | A `ZUNO_SERVER` global, set before the app's scripts run |

The query parameter is remembered, so it only has to be typed once.

### Saying it at build time

For a published app there is a better answer than asking the person: tell the bundle
where its server is, when it is built.

```sh
VITE_ZUNO_SERVER_URL=https://zuno.example.com npm run web:build
```

The built app then knows its backend with no setting at all, which is what "install
the web app and the server comes with it" means in practice — the installed copy has
an address baked into it.

The order of preference is: a `ZUNO_SERVER` global, then the `?server=` parameter, then
the remembered answer, and only then the build-time default. So a person who runs
their own server can still point the app at it, and the app keeps that answer across
launches.

If the server asks for an access key, the key goes in with it:

```sh
VITE_ZUNO_SERVER_URL=https://zuno.example.com \
VITE_ZUNO_SERVER_KEY=your-key \
npm run web:build
```

A key in the bundle is not a secret in the strict sense — anybody can read it. It stops
a stranger who finds the address from using the server, not somebody who reads the
bundle.

### A note on `https` and `http`

A page served over `https` may not fetch an `http` address — with one exception:
`localhost` and `127.0.0.1` count as secure origins, so a page on
`https://your-app.pages.dev` may talk to `http://127.0.0.1:8787`.

Chrome asks for permission first. That is the *private network access* preflight, and
the companion server answers it with `Access-Control-Allow-Private-Network: true`.

Safari does not make the exception, and Firefox has made it only recently. On those
browsers, host the server on a machine with a certificate, or serve the frontend from
the server itself.

### Chrome asks permission before it reaches the server

A page on a public address asking for `http://127.0.0.1:8787` is asking for a device on
the local network, and Chrome treats it as such. The request is a cross-origin `POST`
with a JSON body, so it needs a preflight, and Chrome blocks *the preflight* until the
site is allowed to reach the local network:

```
net::ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS
```

The server answers the preflight correctly — `Access-Control-Allow-Private-Network: true`
and the rest — but that is no longer enough on its own. Chrome 138 and later ask the
person first, and the answer is remembered for the site.

So the first time the hosted app talks to the server, the browser may put up a prompt
about local network access. Say yes. A page served by the server itself never asks,
because it is already talking to itself.

Headless Chrome says no on its own — there is nobody to answer the prompt — so the
automated tests cannot see the server from a public address. That is a limit of the
tests, not of the app: the same page in a real browser finds the server and uses it.

---

## Running the server somewhere else

The server has to be on the machine that plays the music, so "somewhere else" means
somewhere else on that machine — a container, a service, a tiny VM.

### As a service

```sh
node server/index.mjs
```

With systemd:

```ini
[Unit]
Description=Zuno companion server
After=network.target

[Service]
WorkingDirectory=/opt/zuno
ExecStart=/usr/bin/node server/index.mjs
Environment=ZUNO_HOST=127.0.0.1
Environment=ZUNO_PORT=8787
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

### In a container

There is a `Dockerfile` in the repository. It builds the web bundle and runs the
server, and it needs no dependencies of its own:

```sh
docker build -t zuno .
docker run -p 8787:8787 -v zuno-data:/data zuno
```

There is a `docker-compose.yml` beside it, with the environment spelled out.

The container's address is not `127.0.0.1` from the browser's point of view, so the
page has to be told where it is. A container also breaks the IP binding: the audio is
downloaded from the container's IP and signed for it, which is fine as long as the
browser plays the bytes the container sent — and it does, because the container sends
the bytes.

### On a free cloud host

Because the server downloads the audio and serves the bytes back itself, it does not
have to be on the same machine as the browser. It can live on a free cloud host, with
`ZUNO_HOST=0.0.0.0` and a persistent volume mounted over the data folder.

The server can serve the app as well as the API — it already serves `dist/` — so one
address can be both the page and its backend. That is the simplest arrangement: no
CORS, no local-network permission prompt, and the installed app points at the address
it was installed from.

#### The settings it takes

| Variable | What it does | On a laptop | In the cloud |
| --- | --- | --- | --- |
| `ZUNO_HOST` | The address it listens on | `127.0.0.1` | `0.0.0.0` |
| `ZUNO_PORT` | The port | `8787` | `8787` |
| `ZUNO_DATA_DIR` | Where the session, the offline store and the logs live | `.zuno-data` | `/data` |
| `ZUNO_ACCESS_KEY` | The key a caller has to present | unset — nobody else can reach it | set — required |
| `ZUNO_PUBLIC_URL` | The address the browser reaches it at | unset | `https://zuno.example.com` |
| `ZUNO_TRUST_PROXY` | Believe `x-forwarded-*` | unset | `1` behind a managed proxy |
| `ZUNO_HEADLESS` | "There is no screen here" | unset | `1` |

`ZUNO_PUBLIC_URL` is what the server hands the browser as the address of the audio it
has downloaded. Without it the server works it out from the request's own `Host` header,
which is right behind most proxies and wrong behind some.

#### The access key

A server on the internet has to ask for a key. It holds a YouTube session, a Discord
socket and a Last.fm session, and it will fetch and stream anything it is asked to.
Without a key, that is an open proxy on somebody else's bill.

With `ZUNO_ACCESS_KEY` set:

- Every request under `/__zuno/` must carry the key in the `x-zuno-key` header.
- The event stream is the exception — an `EventSource` cannot send a header of its own,
  so the key goes in the query string there: `/__zuno/events?key=…`.
- The health check answers without a key, because a platform's uptime check has nowhere
  to put one — but it says less when the caller has no key.
- The page, the bundle and the icons are open. A key in the page's own address would be
  in the way for everybody, including the owner.

The app sends the key by itself when the bundle was built with
`VITE_ZUNO_SERVER_KEY`.

#### Signing in

Sign-in wants a visible browser: the server opens a real Chrome window and waits five
minutes for somebody to sign in. There is nobody to click it on a cloud host, so the
server says so plainly rather than failing obscurely.

The way round it is to sign in on a machine that has a screen and hand the session
over:

```sh
npm run web:signin          # on your own machine — a browser window opens
npm run web:push-session    # copies the session to the cloud server
```

The cookie is read from the local server's own state file and sent straight over the
wire; it is never printed. The cloud server stores it in its own data folder like any
other account.

#### Discord's presence

Discord RPC talks to a local Discord client over a socket. It only works when the
server is on the same machine as Discord — which is to say, it does not work on a cloud
host at all. Last.fm works from anywhere, because it is an ordinary HTTP call.

#### Where to put it

| Host | What you get | The catch |
| --- | --- | --- |
| **Oracle Cloud Always Free** | A small VM that never sleeps, with a disk that persists and 10 TB of traffic a month | Signing up wants a card, and the VM has to be made by hand the first time |
| **Render Hobby** | The easiest: connect the repository and it deploys | It sleeps after fifteen minutes idle, the disk is wiped on every deploy, and 5 GB of traffic a month |
| **Koyeb** | The same shape as Render | Its free tier has gone |
| **Cloudflare Pages, Netlify, GitHub Pages** | They are static hosts — they cannot run the server | Use them for the page only, and point the page at the server |

The datacentre address is worth thinking about: YouTube is more likely to draw its bot
checks against an address that belongs to a datacentre than against a home connection.
It is not a certainty, and it is not a reason not to try, but it is a reason to keep
the local server as the one you use day to day.

#### Setting up a machine you have a shell on

`deploy/setup.sh` does the whole of it on a fresh Ubuntu machine — Node 22, the app in
`/opt/zuno`, the web bundle built, the server under systemd, and a certificate with
Certbot if the address has a name pointing at it:

```sh
ssh ubuntu@your-host 'git clone https://github.com/swanikerjohnprince-droid/zuno-windows-build.git /tmp/zuno && bash /tmp/zuno/deploy/setup.sh'
```

The two things it cannot choose are the key and the address; they are set in
`/etc/zuno.env`, which `deploy/zuno.env.example` is the template for.

#### Doing it with Docker

The image in the repository builds the bundle and runs the server:

```sh
docker build -t zuno .
docker run -p 8787:8787 \
  -e ZUNO_ACCESS_KEY=your-key \
  -e ZUNO_PUBLIC_URL=https://zuno.example.com \
  -v zuno-data:/data \
  zuno
```

There is a `docker-compose.yml` and a `render.yaml` as well, for the two hosts that
read them.

#### On Render, in one command

Render's free plan is a real server on the internet for no money. Give it an API key
from Account Settings, and the rest is one command:

```sh
RENDER_API_KEY=your-key npm run web:deploy:render
```

It creates the service if it is not there yet, sets the environment, starts a deploy
and prints the address and the access key. The key can be given beforehand with
`ZUNO_ACCESS_KEY`, so the same key is used every time.

Remember what the free plan means: the service sleeps after fifteen minutes idle, the
disk is wiped on every deploy, and there are 5 GB of traffic a month.

#### What it costs you, and it is not nothing

- **The music goes through the host.** Every track is downloaded there and sent on, so
  the host's traffic quota is the limit. Render's 5 GB is roughly an hour of music.
- **The offline store is the host's disk.** A free tier usually wipes that on every
  deploy and every restart, so downloaded tracks vanish. It needs a volume that
  survives, which usually means the paid tier — or Oracle, whose Always Free VM has a
  real disk.
- **Sign-in wants a visible browser**, as above.
- **Discord's presence wants the Discord client.**
- **A datacentre IP is more likely to draw YouTube's bot checks.**

So the local server is still the better answer for a personal DJ app: it costs nothing,
it has no quota, the offline store survives a restart, and both sign-in and Discord
work. The cloud host is for the case where you want the server running somewhere other
than the machine you are sitting at.

---

## What works offline

| | Offline |
| --- | --- |
| The app shell, the player, the settings, the queue | Yes — the service worker has it |
| Tracks you downloaded | Yes — they are on disk, in the server's offline store |
| The track lists (YouTube Music, the labels) | No — they are fetched from the network |
| Search | No |

A downloaded track is a file in `.zuno-data/offline-audio-v1/`, named after the track's
id. The server keeps them; the browser asks for them by id and the server serves them
with the byte ranges the player needs.

The id is escaped into a file name rather than used as one. The labels' ids carry a
colon — `shemen:452` — and Windows does not allow a colon in a file name at all, so the
store writes `shemen%3A452.bin` and reads the id back out of it. The desktop build
refuses a label's id outright, so a track from the label cannot be saved for offline
there; in the browser it can.

---

## The audio engine

Three engines exist, and the settings choose between them:

| Engine | What it is | In the browser |
| --- | --- | --- |
| `rust` | The desktop's Rust engine — symphonia, cpal, rodio | Replaced by the Web Audio engine, and the default |
| `iframe` | Google's own player in a hidden frame | Works, but it has no second deck |
| `native` | An `<audio>` element | Works |

The browser build starts on the Web Audio engine, and it has to. The label's tracks —
the ones on Shemen and First Love — are not YouTube videos, so the IFrame player cannot
play them at all, and the IFrame player has no second deck, which is what DJ Mode is
made of. `iframe` stays selectable for anyone who would rather have Google's own player
for the YouTube tracks.

The web build's `rust` engine is a faithful port of the Rust one:

- Two decks, a crossfader, a tempo fader, a keylock, a key shift.
- Equal-power crossfade, the same curve the Rust engine uses.
- The tempo and key controls produce the same numbers as the Rust engine's
  `apply_speed`: the key is a pitch multiplier of `2^(semitones / 12)`, the tempo
  decides how the time-stretching and the resampling divide the work, and the result is
  clamped to the same limits.
- A waveform, a tempo estimate and a Camelot key, computed in the browser.

The one thing a browser cannot do is the Rust engine's split between the time-stretching
stage and the resampling stage, because an `AudioBufferSourceNode` delivers one frame
per output frame. The browser's mapping is therefore:

| | Rust | Browser |
| --- | --- | --- |
| Source rate | — | the whole chain speed |
| Worklet `stretch` | — | the time-stretching factor |
| Worklet `resample` | — | the reciprocal of the time-stretching factor |
| Final pitch | the resampling rate | the chain speed over the time-stretching factor |
| Final speed | the chain speed | the chain speed |

The result is the same in the cases that matter: with keylock on, the pitch stays and
the tempo changes; with keylock off, the tempo changes and the pitch rides it.

The time-stretching itself is a Web Audio worklet — a WSOLA with a Catmull-Rom
resampler — in `src/bridge/dsp/wsolaWorklet.js`. If a browser refuses to load it (some
older builds of Chrome never settle `addModule`), the deck falls back to playing
without it: the timing stays right, the pitch rides the tempo like a turntable, and the
app says so in the log.

### What a track costs in memory

The browser decodes a whole track before it plays it, the same way the desktop engine
does, and a decoded track is four bytes per sample per channel. A twelve-minute stereo
song at 48 kHz is about 275 megabytes of audio.

So the cache of decoded tracks is bounded by bytes as well as by count — three tracks is
a number, but 320 megabytes is what actually costs something. A long track is kept on its
own; short ones share the space.

---

## Downloading

The label's downloads are the slow part of the web build. Its throughput swings between
70 kB/s and 1.3 MB/s on the same connection, so a seven-megabyte track can arrive in ten
seconds or in two minutes, and nothing about it is under the app's control.

Three things are done about that:

- **The progress is reported.** The server watches the download and pushes the percentage
  over the event stream; the player bar shows `Downloading… 42%` while it happens. The
  offline store's own progress event has the same shape, so one code path serves both.

- **A slow transfer is allowed to be slow.** The deadline is a *stall* deadline, not a
  total one: the transfer is given up on only when no byte has arrived for a minute. A
  download at 70 kB/s is working, and throwing it away would be the wrong call.

- **A dead transfer is retried.** The slowness is per connection, so the second attempt to
  a URL whose first attempt crawled is routinely the quick one.

- **A track is not fetched twice.** The app downloads a track to play it, and the offline
  copy is the same bytes, so the server writes the copy it already has rather than
  spending the label's bandwidth on it again.

### The request that takes minutes

The app asks the server to download a track, and the answer comes back when the track
has arrived. That can be several minutes, and a browser that has heard nothing for five
minutes gives up on the request — Chrome's timeout is on the silence, not on the work.

So the server holds the response open and says it is alive: after half a minute the
response is flushed, and a newline goes out every fifteen seconds after that. The
heartbeat is a newline because JSON does not mind a newline in front of it, and the
answer the client reads is the same answer it always was.

The event stream gets the same treatment, for the same reason. An app that is open and
idle is silent for hours, and a stream that is torn down and rebuilt every five minutes
is a stream that is always reconnecting.

---

## Tests

```sh
npm run check                    # the repo's own self-checks
npm run typecheck                # the TypeScript
npm run test:web                 # every browser test, with the server started for you

node server/test-id3.mjs         # the ID3v2 repair
node server/test-dsp.mjs         # the WSOLA worklet, in a real browser
node server/test-decode.mjs FILE # decodeAudioData on a file, in a real browser
node server/test-ipc-keepalive.mjs # a long answer still arrives
node server/test-access-key.mjs  # the key guards the server
node server/test-pwa.mjs         # the installable app, and the offline reload
node server/test-signin-cleanup.mjs # the sign-in closes the browser it opened
node server/test-offline-store.mjs # the offline store's file naming
node server/test-download-progress.mjs # the download reports its progress
node server/test-web-decode.mjs  # the browser fetches and decodes a real track
node server/test-app.mjs         # the whole app, playing music, in a real browser
```

Eight of them need the companion server running, and six of those drive a headless
Chrome over the DevTools protocol. `npm run test:web` starts the server, runs them in
turn and stops it again.

Three of them need nothing at all: the ID3 repair and the long-answer test both run on
their own, and the access-key test starts a second server of its own, with a key and a
throwaway data folder.

The app test plays a fixed track, found by searching for it rather than by taking the
first row of the label's live "most played" list — that list is ordered by how often a
song has been played, so its first row moves, and the row it lands on decides how many
megabytes the test has to download before it can assert anything.
