## Quick Install

Three quick ways to get Yuvomi running from scratch. Every way, app stores and Home Assistant included, is under [Step-by-Step Installation](#step-by-step-installation), each with its option letter.

### Web Installer (recommended, all platforms)

```bash
git clone https://github.com/ulsklyc/yuvomi.git && cd yuvomi
node tools/installer/install-server.js
# Open http://localhost:8090
```

Requires Node.js 24.12 or newer on the host. The browser-based wizard is fully localized (28 languages, auto-detected from your browser), detects your container engine (Docker or Podman) first, then configures your `.env` - including optional reverse-proxy/HTTPS, Single Sign-On (OIDC), and automatic backups - starts the container, and creates your admin account. The engine still runs the app itself.

### CLI Installer (Linux / macOS)

```bash
git clone https://github.com/ulsklyc/yuvomi.git && cd yuvomi
bash install.sh
```

The script checks prerequisites, generates security keys, asks for the base URL your household will use, configures optional integrations (weather via Open-Meteo coordinates, calendars, document storage), starts the container (Docker or Podman — auto-detected), and creates your admin account. Like the web installer, it is fully localized in 28 languages and auto-detects yours from the shell environment (`LANG`/`LC_ALL`).

Running it again on an existing installation is safe, in two ways:

- **Security keys are never regenerated.** `SESSION_SECRET` and `DB_ENCRYPTION_KEY` already present in your `.env` are kept, so the database stays readable. Remove a key from `.env` if you deliberately want a new one.
- **Settings the script does not ask about are carried over.** Anything you added by hand or through the web installer — `EMAIL_SMTP_*`, `OIDC_*`, `WEBDAV_BACKUP_*`, `VAPID_SUBJECT`, `LOG_LEVEL` and the rest — is copied from the previous `.env` into the new one, and the script reports how many entries it kept. Only the values the dialog itself asks about are replaced by your answers. The previous file is still backed up to `.env.bak-<timestamp>` first.

> **Base URL.** The script asks for the absolute origin your household will open (default `http://<host>:<port>`) and writes it as `BASE_URL`. Behind a reverse proxy, enter the public address there — for example `https://yuvomi.example.com`. Without it the server sends no password-reset or invitation emails at all, because it deliberately does not trust the request's `Host` header.

Force a specific language with `--lang` (one of `de en es fr it sv el ru tr zh zh-Hant ja ar hi pt-BR pt uk pl nl cs vi hu ko id fa fil nb ca`):

```bash
bash install.sh --lang de
```

Non-interactive mode (CI/provisioning — provide your own `.env`):

```bash
bash install.sh --env-file /path/to/.env
```

### Manual (Docker or Podman, no clone required)

```bash
curl -O https://raw.githubusercontent.com/ulsklyc/yuvomi/main/docker-compose.yml
curl -O https://raw.githubusercontent.com/ulsklyc/yuvomi/main/.env.example
cp .env.example .env
openssl rand -hex 32   # SESSION_SECRET
openssl rand -hex 32   # DB_ENCRYPTION_KEY
```

> **Now open `.env` and replace both `REPLACE_WITH_…` placeholders** with the two values you just
> generated, in that order, and write the second one down: it is the database key, and nothing can
> recover it. With a placeholder left in, Yuvomi refuses to start. Or delete both lines: Yuvomi then
> generates both on the first start (see [Secrets generated on first start](#secrets-generated-on-first-start)).
> To run without encryption, delete the `DB_ENCRYPTION_KEY` line and set `DB_ENCRYPTION_AUTO_KEY=false`.

```bash
docker compose up -d
```

**Podman (RHEL / Fedora / CentOS Stream):** grab `podman-compose.yml` instead - it
adds the SELinux `:Z` relabel so the rootless container can write to its volumes:

```bash
curl -O https://raw.githubusercontent.com/ulsklyc/yuvomi/main/podman-compose.yml
curl -O https://raw.githubusercontent.com/ulsklyc/yuvomi/main/.env.example
cp .env.example .env
openssl rand -hex 32   # SESSION_SECRET
openssl rand -hex 32   # DB_ENCRYPTION_KEY
```

Fill in `.env` as described above, then start it:

```bash
podman compose -f podman-compose.yml up -d   # or: podman-compose -f podman-compose.yml up -d
```

Then open the WebUI — the first visit guides you through creating your admin account in
the browser. Headless deployments can instead create it from the container console with
`docker compose exec yuvomi node setup.js` (or the matching `podman compose … exec`).

---

# Installation Guide

Complete setup instructions for Yuvomi - from Docker installation to your first login.

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Prerequisites](#prerequisites)
- [Step-by-Step Installation](#step-by-step-installation)
- [Environment Variables](#environment-variables)
- [HTTPS / Reverse Proxy (Nginx)](#https--reverse-proxy-nginx)
- [Connect AI Apps](#connect-ai-apps)
- [Podman & systemd Autostart (rootless)](#podman--systemd-autostart-rootless)
- [Updates](#updates)
- [Backup & Restore](#backup--restore)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)

---

## Architecture Overview

Yuvomi is a self-hosted family planner that runs as a single Docker container. The Express.js backend serves both the API and the static frontend files. Application data is stored in a SQLCipher-encrypted SQLite database inside a host-mounted data folder, and automated database backups are written to a separate host-mounted backup folder. Optionally, newly uploaded document files can be stored on a mounted host folder or on a WebDAV server instead of inside SQLite.

```
Browser ──HTTP──▶ Docker Container (Express.js :3000) ──▶ SQLite/SQLCipher (/data/yuvomi.db)

With HTTPS (recommended for network access):
Browser ──HTTPS──▶ Nginx (Reverse Proxy) ──HTTP──▶ Docker Container (Express.js :3000) ──▶ SQLite/SQLCipher
```

For local-only access, the Docker container is all you need. If you want to access Yuvomi from other devices on your network or the internet, add Nginx as a reverse proxy with SSL.

---

## Prerequisites

### Docker & Docker Compose

Docker packages your application and all its dependencies into a container, so you don't need to install Node.js, SQLCipher, or anything else on your host system. Docker Compose orchestrates the container using a simple configuration file.

Install Docker for your platform:

- **Linux**: [docs.docker.com/engine/install](https://docs.docker.com/engine/install/)
- **macOS**: [docs.docker.com/desktop/install/mac-install](https://docs.docker.com/desktop/install/mac-install/)
- **Windows**: [docs.docker.com/desktop/install/windows-install](https://docs.docker.com/desktop/install/windows-install/)

Verify your installation:

```bash
docker --version           # Docker version 27.x.x or later
docker compose version     # Docker Compose version v2.x.x
```

### Podman (alternative to Docker, RHEL / Fedora / CentOS Stream)

RHEL-based distributions ship **Podman** (often rootless) and **SELinux** instead of
Docker. Yuvomi supports Podman out of the box: both installers auto-detect it, and a
dedicated `podman-compose.yml` adds the SELinux `:Z` volume relabel. Install Podman and
either the `podman compose` subcommand (Podman 4.1+) or the `podman-compose` package:

```bash
sudo dnf install -y podman podman-compose   # Fedora / RHEL 9+ / CentOS Stream
podman --version              # podman version 4.x / 5.x
podman compose version        # or: podman-compose --version
```

No extra SELinux configuration is required — the `:Z` labels in `podman-compose.yml`
(and the Quadlet unit) relabel the bind mounts for the container automatically.

### Git

You need Git to clone the repository and pull updates later.

- **All platforms**: [git-scm.com/downloads](https://git-scm.com/downloads)

```bash
git --version              # git version 2.x.x
```

### System Requirements

- **RAM**: 256 MB minimum (the container is lightweight)
- **Disk**: ~500 MB for the Docker image, plus space for your database
- **CPU**: `amd64` and `arm64` images are published (x86 servers, Raspberry Pi 4/5, Apple Silicon, most NAS devices)
- **Browser**: see [Browser Support](#browser-support) below

### Browser Support

Measured on 9 November 2026 against the browser floor the app is built for (`build.target` in
`vite.config.ts`), with the version data of MDN's
[browser-compat-data](https://github.com/mdn/browser-compat-data). Edge, Opera, Samsung
Internet and other Chromium browsers follow the Chrome column. Every browser on iPhone and iPad
uses Safari's engine, so there the iOS version counts, not the browser.

| | Chrome / Edge | Firefox | Safari (macOS) | iOS / iPadOS |
|---|---|---|---|---|
| **Starts, every screen opens, scrolls** | 105 | 115 | 15.4 | 15.4 |

**Below this row Yuvomi shows a notice page instead of the app.** A small script that runs
before anything else checks for two features that arrived at the floor (CSS cascade layers and
`Object.hasOwn`); a browser without them is sent to a page in German or English that names
these versions and suggests updating the browser or the device, or using another browser.
Chrome 99 to 104 and Firefox 97 to 114 pass that check although they are below the row: there
the app starts, but single screens can stay empty.

**Above the row Yuvomi works but looks or behaves differently up to these versions:**

| Feature | Chrome | Firefox | Safari | Without it |
|---|---|---|---|---|
| `color-mix()` | 111 | 113 | 16.2 | Tinted surfaces and hover states lose their color; the dialog backdrop loses its tint. Where that would lose information, a plain color stands in: primary buttons, the add button, toasts, holidays, selected rows and filters, the search overlay, note and shift colors (as a ring) and empty checklist boxes |
| `:has()` | 105 | 121 | 15.4 | Layout details: toolbar wrapping, the space kept free above the bottom navigation, full-height split pages |
| Container queries | 105 | 110 | 16 | Cards and lists keep their narrow layout; split views stay in one column |
| `dvh` | 108 | 101 | 15.4 | Heights fall back to `vh`; on a phone the bottom edge can sit under the browser's toolbar |
| `inert` | 102 | 112 | 15.5 | Behind an open dialog the page stays reachable with the keyboard |
| Subgrid, `text-wrap: balance`, `@starting-style` | 117 | 129 | 17.5 | Fasting week chart alignment, balanced headings, the date picker's fade-in |
| Document preview (bundled PDF.js 4.10) | 94 | 93 | 16.4 | PDFs do not open in the viewer; PDF.js itself targets current browsers, so treat these as a lower bound |

Menus behind a button (Popover, Chrome 114, Firefox 125, Safari 17) work below those versions
too: where the browser lacks the feature, Yuvomi loads a small polyfill for it; browsers that
have it load nothing extra.

Newer features that change nothing essential are not counted: `text-wrap: pretty`,
`hyphenate-limit-chars`, `prefers-reduced-transparency`, `scrollbar-width` and `scrollbar-color`
(WebKit has its own scrollbar styling), masonry behind `@supports`. On iOS before 18.3 a popover
menu does not close when you tap next to it.

Firefox ESR 115 sits at the floor: it works, but without `:has()` and balanced headings. Firefox ESR 128 and later have everything except the date picker's fade-in.

`npm run test:old-browser-fallbacks` keeps the row true: the scripts that run before the first
screen may not call APIs newer than it, no module may use syntax newer than it, and no
stylesheet may use a construct that makes such a browser drop a whole block. The suite reads
the row from this table, so a change to the floor changes the guard with it;
`npm run test:browser-floor-page` holds the notice page to `build.target`.

---

## Step-by-Step Installation

There are nine ways to get Yuvomi running. **Option A** (web installer) is recommended for most users — it walks you through every step in your browser. **Option B** (pre-built image) is a quick manual alternative. **Option C** (build from source) is for contributors or custom builds. **Options D–F** install directly from a NAS/home-server app store with no terminal required: **Option D** (TrueNAS SCALE), **Option E** (Umbrel), and **Option F** (Unraid). **Option G** covers Portainer, whether you paste the stack or let it follow this repository via Git. **Option H** runs Yuvomi as an app next to Home Assistant, **Option I** as a YunoHost app. On Proxmox, a community helper script sets up a container in one command ([Proxmox](#proxmox) below Option I); the other paths run in a Debian LXC as they do on any Linux server.

---

### Option A — Web Installer (Recommended)

Requires Node.js 24.12 or newer and Docker or Podman on the host.

#### 1. Clone the Repository

```bash
git clone https://github.com/ulsklyc/yuvomi.git
cd yuvomi
```

#### 2. Start the Installer

```bash
node tools/installer/install-server.js
```

#### 3. Open the Wizard

Open your browser and navigate to **http://localhost:8090**. The wizard detects your browser language (28 languages supported), verifies that a container engine is available (Docker with Compose v2, or Podman with `podman compose` / `podman-compose`), and reports an existing `.env` file as well as a running container before you start. The **simple setup** sets the public address (`BASE_URL`) to this computer's private address on your home network, for example `http://192.168.1.20:3000`, so invitation and password-reset links and the app on your phones work on the home Wi-Fi; it skips Docker bridges and VPN tunnels when it looks for that address, and the summary screen lets you change it. When it finds none, it says plainly that Yuvomi is then reachable only on this computer (`http://localhost:3000`). When it finds an existing `.env`, the **simple setup is disabled** and you continue with the advanced setup: the simple path writes fixed values for host, port, `SESSION_SECURE` and `TRUST_PROXY`, which would silently downgrade an installation that already runs behind a reverse proxy. The advanced setup instead fills its fields with the values from your `.env` - port, public address, exposure, timezone, weather, email, sign-on, storage and the rest - so whatever you leave untouched is written back unchanged, a hand-tuned `TRUST_PROXY=2` included, and the review page lists those values instead of "not set up". Passwords, client secrets and keys are never sent to the browser: their fields stay empty with the note "Current value is kept", and the installer puts the existing line back when it saves. The wizard then guides you through:

- Basics - domain/IP, HTTP host port (`OIKOS_HTTP_PORT`), timezone (`TZ`, which pre-sets the household zone; that one is changeable later under Settings → Account → Appearance → Region), how Yuvomi is exposed (`SESSION_SECURE`, `TRUST_PROXY`) and the public address (`BASE_URL`). The exposure choice follows the host you enter, and the wizard rejects an `http://` address combined with enforced secure cookies - nobody could sign in to that combination. A public address without `http://` or `https://` is refused with a message instead of being silently replaced by the address derived from host and port. A timezone the browser does not recognise (`Europe/Berln`) is refused on the spot instead of silently falling back to UTC
- Security key generation (`SESSION_SECRET`, `DB_ENCRYPTION_KEY`) — on a re-run, keys already present in your `.env` are kept rather than regenerated, so running the wizard again on a live installation cannot lock you out of your encrypted database
- Optional integrations (weather, Google Calendar, Outlook, Apple CalDAV)
- Email/SMTP for the "forgot password" flow (`EMAIL_SMTP_*`, `EMAIL_FROM_*`)
- Storage & backups — the host data folder (`DATA_DIR`), the upload limit for every file (`MAX_UPLOAD_MB`, 1-100 MB), automatic backups, off-site WebDAV backups and the three document storage options. Everything that decides where data lives
- Advanced settings - Single Sign-On (OIDC or Home Assistant), the four home-network permissions for calendar subscriptions, recipe mirrors, waste collection feeds and a WebDAV target (they lift the SSRF protection and are asked as one group), whether admins may install modules from Settings, the calendar sync interval, live currency rates and the Web-Push contact. Everything that decides what Yuvomi connects to
- Writing your `.env` file (an existing `.env` is backed up to `.env.bak-<timestamp>` first)
- Starting the container (via Docker or Podman, whichever was detected)
- Creating your admin account, in the language you set up in

The final screen lets you **download a copy of your `.env`** — keep it safe, as it holds the encryption keys that cannot be recovered if lost. The file is fetched from the server rather than rebuilt in the browser, so it contains the real values, including keys carried over from an earlier run that the browser itself never receives. If the download fails (most likely because the installer has already shut down), the screen says so instead of reporting success, and points you at the `.env` on disk.

Download the file before you close the tab: the installer server shuts down **5 minutes after your admin account is created**, and after 30 minutes of inactivity otherwise.

The final screen also links to the next three steps on your new instance: inviting your family, choosing which modules to enable, and installing Yuvomi on your phones. Running the wizard again on an installation that already has an admin account is a supported case — it writes your `.env`, restarts the container and takes you to that same screen instead of failing.

---

### Option B — Pre-built Image

A ready-to-use Docker image is published to the GitHub Container Registry on every release. You only need two files.

#### 1. Download the Compose File and Example Config

```bash
curl -O https://raw.githubusercontent.com/ulsklyc/yuvomi/main/docker-compose.yml
curl -O https://raw.githubusercontent.com/ulsklyc/yuvomi/main/.env.example
```

#### 2. Configure Environment Variables

```bash
cp .env.example .env
```

Open `.env` and set the two secrets:

```bash
SESSION_SECRET=<YOUR-SECRET>
DB_ENCRYPTION_KEY=<YOUR-SECRET>
```

Generate a secure value for each:

```bash
openssl rand -hex 32
openssl rand -hex 32
```

That prints **two** values: paste one as `SESSION_SECRET` and the other as `DB_ENCRYPTION_KEY`. Alternatively, delete both lines and Yuvomi generates them on the first start (see [Secrets generated on first start](#secrets-generated-on-first-start)). See [Environment Variables](#environment-variables) for all options.

#### 3. Start the Container

```bash
docker compose up -d
```

Docker pulls `ghcr.io/ulsklyc/yuvomi:latest` automatically. Nothing to build or install on the host, not even Node.js; the image carries the built app.

> **Pinning a version.** Every release is also published under its exact version (`2.105.0`, never
> moved). Two tags move: `2.104` follows the latest patch of that minor, `main` the current
> development state. To pin production to a known-good release,
> set `image: ghcr.io/ulsklyc/yuvomi:2.105.0` in your compose file and bump it
> deliberately; `latest` always points at the newest release.
>
> **Going back to an earlier release** is the same move in reverse: pin the previous tag and
> restart. Whether your database can follow depends on whether the newer release ran a
> migration, see [Going back](#going-back). A foundation release (its CHANGELOG block starts
> with "Foundation") rolls back this way with your data untouched when it brings no migration;
> its "Foundation" section says which case it is.


> **Verifying what you pull.** Every image the publish workflow builds is signed at build
> time with [cosign](https://github.com/sigstore/cosign), keyless, under the identity of
> that workflow, and carries a build provenance attestation and an SBOM. To check that the
> image you are about to run is one GitHub built from a release tag of this repository:
>
> ```bash
> cosign verify ghcr.io/ulsklyc/yuvomi:2.105.0 \
>   --certificate-oidc-issuer https://token.actions.githubusercontent.com \
>   --certificate-identity-regexp '^https://github.com/ulsklyc/yuvomi/.github/workflows/docker-publish.yml@refs/tags/v'
> ```
>
> A passing check prints the certificate's claims, including the tag it was built from;
> anything else means the image is not one this repository released. The `main` tag is
> signed too, under `refs/heads/main`, which the pattern above deliberately excludes. Tags
> published before September 2026 carry no signature. Provenance and SBOM travel inside the
> image: `docker buildx imagetools inspect ghcr.io/ulsklyc/yuvomi:2.105.0 --format '{{ json .Provenance }}'`.

> **Verify a release tarball.** Releases from November 2026 on also carry the app as a tarball,
> `yuvomi-<version>-dist.tar.gz` (one top-level folder `yuvomi-<version>/`), next to a
> `SHA256SUMS` file and a build provenance attestation over both, made by
> `.github/workflows/release-assets.yml` from the release tag. YunoHost and the Proxmox script
> install from it. If you install from the tarball yourself, check it before you unpack it:
>
> ```bash
> gh release download v<version> --repo ulsklyc/yuvomi --pattern 'yuvomi-*-dist.tar.gz' --pattern SHA256SUMS
> sha256sum -c SHA256SUMS
> gh attestation verify yuvomi-<version>-dist.tar.gz -R ulsklyc/yuvomi \
>   --signer-workflow ulsklyc/yuvomi/.github/workflows/release-assets.yml \
>   --source-ref refs/tags/v<version>
> ```
>
> `sha256sum -c` proves the download is complete and matches the published sum;
> `gh attestation verify` proves GitHub built the file from this repository with that
> workflow, from that release tag, which a checksum alone cannot. On macOS use `shasum -a 256 -c SHA256SUMS`. The
> YunoHost package does not need either step from you: its manifest pins the sha256 of the
> tarball it installs, and YunoHost refuses a download that does not match it.

Continue with [Step 4 — Verify](#4-verify-the-container-is-running).

---

### Option C — Build from Source

#### 1. Clone the Repository

```bash
git clone https://github.com/ulsklyc/yuvomi.git
cd yuvomi
```

#### 2. Configure Environment Variables

```bash
cp .env.example .env
```

Open `.env` and set the two required secrets (see above). Generate them with `openssl rand -hex 32`.

#### 3. Build and Start the Container

```bash
docker compose up -d --build
```

- `--build` builds the Docker image locally (npm packages, including the native database module).
- `-d` runs the container in the background.

The first build takes a few minutes. Subsequent starts are much faster.

### 4. Verify the Container is Running <a name="4-verify-the-container-is-running"></a>

Check the logs to confirm a successful start:

```bash
docker compose logs -f
```

You should see output like:

```
yuvomi  | {"ts":"...","level":"info","mod":"Yuvomi","msg":"Server running on port 3000 | Version 2.105.0"}
yuvomi  | {"ts":"...","level":"info","mod":"Yuvomi","msg":"Environment: production"}
yuvomi  | {"ts":"...","level":"info","mod":"Sync","msg":"Auto-sync active every 15 minutes."}
```

Press `Ctrl+C` to stop following the logs (the container keeps running).

Two paths answer without a login and tell you how the instance is doing:

| Path | Says | During a restore | Use it for |
|---|---|---|---|
| `/health` | the process answers | `200` | the container healthcheck (all shipped descriptors use it) |
| `/readyz` | the instance can serve right now | `503` | a load balancer, a reverse proxy check, an uptime monitor |

`/readyz` answers `200 {"status":"ready"}`, or `503 {"status":"not_ready","reason":"..."}` with one
of four reasons: `restore_in_progress`, `database_closed` (a restore failed and left no open
database - restart Yuvomi), `schema_behind` (the database is older than this version expects) and
`data_dir_not_writable` (the folder of the database file refuses writes - check the volume's
ownership). Do not point a container healthcheck at `/readyz`: Docker would restart the container
in the middle of a restore.

```bash
curl -s http://localhost:3000/readyz
```

### 5. Create the First Admin Account

On the first visit, Yuvomi detects that no account exists yet and guides you through
creating your admin account directly in the browser (see step 6). The form asks for:
- **Username** (3–64 characters; letters, numbers, dots, hyphens, underscores)
- **Display name** (e.g. "Jane Doe")
- **Password** (minimum 8 characters, with a confirmation field)

After you submit, Yuvomi creates the admin, signs you in automatically, and the setup
form is no longer reachable.

**Headless alternative (CLI):** if you prefer not to use the browser — or are scripting
a provisioning step — create the admin from the container console instead:

```bash
docker compose exec yuvomi node setup.js
```

### 6. Open Yuvomi

Open your browser and navigate to:

```
http://localhost:3000
```

Log in with the admin credentials you just created. You can add family members from the **Settings** page: either invite them with a link so they choose their own password, or create the account directly and hand over the credentials yourself.

---

### Option D — TrueNAS SCALE (Community Apps Catalog)

No terminal required. Yuvomi is available directly in the TrueNAS SCALE Community Apps Catalog.

#### 1. Open the Apps Catalog

In your TrueNAS SCALE web UI, go to **Apps → Discover Apps** and search for **Yuvomi**.

#### 2. Configure and Install

Click **Install**. Fill in the configuration form:

- **Session Secret** (optional) — leave empty and Yuvomi generates one on the first start, kept in `.secrets/` next to the database (see [Secrets generated on first start](#secrets-generated-on-first-start)); or set a long random string of your own
- **Database Encryption Key** (optional) — same: left empty on a new installation, Yuvomi generates one. Set your own with `openssl rand -hex 32` to keep it under your control. Either way back it up — **Settings → Household → Backup and restore** shows it — it cannot be recovered or changed on an existing database
- Adjust port and storage paths as needed

Click **Install** to start the container.

#### 3. Open the WebUI

Once the app status shows **Running**, click **WebUI** in the Apps overview. The first visit guides you through creating your admin account in the browser.

---

### Option E — Umbrel (App Store)

No terminal required. Yuvomi is available in the Umbrel App Store — everything runs on, and stays on, your Umbrel.

#### 1. Open the App Store

In your Umbrel dashboard, open the **App Store** and search for **Yuvomi**.

#### 2. Install with One Click

Click **Install**. Umbrel pulls the image and starts the container for you — there are no configuration files to edit.

#### 3. Open Yuvomi

Launch Yuvomi from your Umbrel home screen. The first visit guides you through creating your admin account in the browser.

> **Finish setup right away.** When Umbrel's reverse-proxy authentication is disabled, the unauthenticated first-run setup endpoint is reachable on your LAN until you create the admin account. Complete the first-run setup immediately after installing.

> **No third-party modules on Umbrel.** The store package mounts no modules folder, so the drop-in [modules](../MODULES.md) are not available on this path. Every other install option supports them.

---

### Option F — Unraid (Community Apps)

No terminal required. Yuvomi ships as an Unraid Community Applications template.

#### 1. Open Community Applications

In Unraid, open the **Apps** tab (the Community Applications plugin) and search for **Yuvomi**.

#### 2. Configure the Template

Click **Install**. In the template, set:

- **SESSION_SECRET** (optional) — a long random string. Left empty, Yuvomi generates one on the first start and keeps it in `.secrets/` in the appdata folder (see [Secrets generated on first start](#secrets-generated-on-first-start))
- **DB_ENCRYPTION_KEY** (recommended) — generate with `openssl rand -hex 32`; back it up, it cannot be recovered or changed on an existing database. Left empty on a new installation, Yuvomi generates one on the first start and keeps it in `.secrets/` in the appdata folder (see [Secrets generated on first start](#secrets-generated-on-first-start)). If you are upgrading an installation whose database is still unencrypted, it is encrypted once on the next start and the untouched original is kept as `<DB_PATH>.plaintext-backup`; delete that copy once you have verified the app starts and your data is complete
- Adjust the WebUI port and the appdata path if needed

#### 3. Apply and Open

Click **Apply**. Once the container is running, click the Yuvomi icon → **WebUI**. The first visit guides you through creating your admin account in the browser.

#### Fields locked in Settings

A variable filled in on the template wins over the matching setting in the app: the email and WebDAV document-storage fields show it locked under **Settings**, and the WebDAV backup path and retention use it without saying so. Until 14 September 2026 the template shipped values for seven of these variables (`EMAIL_SMTP_PORT`, `EMAIL_SMTP_SECURE`, `EMAIL_FROM_NAME`, `WEBDAV_BACKUP_PATH`, `WEBDAV_BACKUP_KEEP`, `DOCUMENT_STORAGE_WEBDAV_ENABLED`, `DOCUMENT_STORAGE_WEBDAV_PATH`), so a container created from an older template can carry them although nobody chose them. To manage such a setting in the app again, open the container's **Edit** page, clear the variable and click **Apply**.

---

### Option G — Portainer (Stack or Git/GitOps)

Portainer never places a `.env` file next to the compose file. Whatever you type under **Environment variables** is handed to Compose for `${...}` substitution instead, so the manifest has to list every variable it wants to reach the container. [`docker-compose.portainer.yml`](docker-compose.portainer.yml) lists all common ones; add a line under `environment:` for the rest (`IMMICH_URL`, `IMMICH_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `PASSKEYS_ENABLED`, `DB_ENCRYPTION_AUTO_KEY`, `DB_ALLOW_NEWER_SCHEMA`, `BACKUP_UPLOAD_LIMIT`, `LOG_LEVEL`, `STATIC_BROTLI`, `ENABLE_API_DOCS`, `MCP_INTERNAL_BASE_URL`) — use it rather than the repository's `docker-compose.yml`.

#### Web editor stack

**Stacks → Add stack → Web editor**, paste the contents of [`docker-compose.portainer.yml`](docker-compose.portainer.yml) and deploy. No **Environment variables** are required on a new installation: Yuvomi generates `SESSION_SECRET` and `DB_ENCRYPTION_KEY` on its first start and keeps them in `.secrets/` next to the database, on the `oikos_data` volume (see [Secrets generated on first start](#secrets-generated-on-first-start)). If you are redeploying onto a volume whose database is already encrypted, put that database's key back in `DB_ENCRYPTION_KEY`: an empty field does not generate a replacement, the start is refused. Keep a copy of the database key somewhere else — **Settings → Household → Backup and restore** shows it — because a backup only opens with it.

To keep the two values under your own control instead, add them under **Environment variables**:

- `SESSION_SECRET` — a long random string (`openssl rand -hex 32`)
- `DB_ENCRYPTION_KEY` — same generator; back it up, it cannot be recovered or changed on an existing database

Every other variable is optional and falls back to the default shown in the file. `BASE_URL` is strongly recommended — without it, password reset and invitation mails are never sent.

#### Git / GitOps stack

**Stacks → Add stack → Repository**, repository `https://github.com/ulsklyc/yuvomi`, branch `main`, and set the **Compose path** to:

```
docs/docker-compose.portainer.yml
```

Leave **Environment variables** empty, or add the same ones as above to keep your own values. Auto-update then follows `main` on its own.

#### App template

Yuvomi is in the community catalog [Lissy93/portainer-templates](https://github.com/Lissy93/portainer-templates). Under **Settings → App Templates**, set the URL to `https://raw.githubusercontent.com/Lissy93/portainer-templates/main/templates.json`, then pick **Yuvomi** under **App Templates**. The form offers `SESSION_SECRET` and `DB_ENCRYPTION_KEY` — on a new installation leave both empty and Yuvomi generates them on its first start — plus the host port and `BASE_URL`; everything else keeps the default of [`docker-compose.portainer.yml`](docker-compose.portainer.yml), which the template deploys.

> **Do not point a Git stack at the repository's `docker-compose.yml`.** That file is written for a local clone with a generated `.env` beside it, so it passes most of its configuration through `env_file` — and Portainer clones the repository without one. The deploy then fails on the missing file, and even if it did not, the container would come up without the variables that file expects to find in the `.env` (issues #698, #765).

---

### Option H - Home Assistant (App)

No terminal required. The app from [ulsklyc/yuvomi-home-assistant](https://github.com/ulsklyc/yuvomi-home-assistant) runs the published Yuvomi image next to Home Assistant. It needs Home Assistant OS or a Supervised installation on amd64 or aarch64 (for example a Raspberry Pi 4/5 or Home Assistant Green). This is Yuvomi itself, not an integration: it adds no entities to Home Assistant.

#### 1. Add the Repository

In Home Assistant, go to **Settings → Apps → Install app**, open the menu at the top right, choose **Repositories** and add `https://github.com/ulsklyc/yuvomi-home-assistant`.

#### 2. Install and Start

Search for **Yuvomi**, install it and start it. The app generates `SESSION_SECRET` itself. Database encryption is the **Encrypt database** option on the app's **Configuration** tab: leave the key empty and the app creates one and writes a copy to `db_encryption_key.txt` in its config folder (`/addon_configs/<id>_yuvomi/`). Keep a copy of it outside Home Assistant.

#### 3. Open Yuvomi

Select **Open Web UI**. Yuvomi answers on port 3880 of the Home Assistant host, for example `http://homeassistant.local:3880` (another port is set on the app's **Configuration** tab under **Network**). The first visit guides you through creating your admin account in the browser.

Further environment variables go under **Additional environment variables** on the **Configuration** tab; paths, the session secret and the database key stay with the app. Every option is described on the app's **Documentation** tab.

---

### Option I - YunoHost (Package)

The package from [ulsklyc/yuvomi_ynh](https://github.com/ulsklyc/yuvomi_ynh) installs the official Yuvomi release unchanged, as a systemd service behind YunoHost's nginx, and puts it in every YunoHost backup. It needs YunoHost 12.1.17 or newer on amd64 or arm64. The package is not in the YunoHost catalog yet, so it is installed from its repository.

#### 1. Install the Package

```bash
sudo yunohost app install https://github.com/ulsklyc/yuvomi_ynh
```

#### 2. Answer the Install Questions

Pick a domain or subdomain of its own, for example `family.example.com`: Yuvomi cannot run under a sub path yet ([discussion #2231](https://github.com/ulsklyc/yuvomi/discussions/2231)). Then pick the YunoHost user who becomes the Yuvomi administrator and give that account a password; it is separate from the YunoHost password. Keep the app public (visitors), so the installed app on phones, calendar feeds and API tokens work outside the YunoHost portal.

#### 3. Open Yuvomi

Open the domain and sign in with that account. The package generates `SESSION_SECRET` and `DB_ENCRYPTION_KEY` itself; encryption is always on and the key lives in the app settings, so every YunoHost backup carries it. To move by hand instead, `yunohost app setting yuvomi db_encryption_key` prints it. `.env` is rewritten from the app settings on every upgrade, so variables added there do not survive one. Admin notes are in the package's [doc/ADMIN.md](https://github.com/ulsklyc/yuvomi_ynh/blob/main/doc/ADMIN.md).

---

### Proxmox

The [community-scripts](https://community-scripts.org/scripts/yuvomi) project ships a helper script that creates a Debian 13 LXC and installs Yuvomi in it directly with Node.js, without Docker. Run it on the Proxmox host shell:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/community-scripts/ProxmoxVE/main/ct/yuvomi.sh)"
```

It is maintained there, not in this repository, so read it before you run it. It enables database encryption and writes both secrets to `/opt/yuvomi/.env` inside the container: copy `DB_ENCRYPTION_KEY` from there and keep it safe. Running the same command inside the container updates Yuvomi. The update keeps the database, `.env` and the backups in `/opt/yuvomi/backups`; extension modules in `/opt/yuvomi/modules` are not kept, so copy them out first and back afterwards. The backups are encrypted with `DB_ENCRYPTION_KEY`, so keep the key with every copy. To run the Docker setup instead, create an unprivileged Debian LXC with `nesting=1` (or a VM) and follow Option B inside it; the [Proxmox guide on yuvomi.cloud](https://yuvomi.cloud/install.html#proxmox) has the commands.

---

## Environment Variables

All configuration happens in the `.env` file. The container reads these values on startup.

> **Self-hosting under the GDPR?** Several optional integrations below (weather, Google/OIDC SSO, the Outlook push via Microsoft Graph, WebDAV backup, WebDAV document storage) can send data to third parties, some outside the EU/EEA. See [Privacy for self-hosters](PRIVACY-FOR-SELFHOSTERS.md) for per-service third-country assessments, data-processing-agreement notes and log-retention guidance before enabling them. The Outlook push deserves a look before you switch it on: event titles, notes and locations leave the server as free text, assigned members' names travel in the title, and a personal Microsoft account cannot be covered by a data-processing agreement (see section 2.16 there).

### Server

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `PORT` | Port the Express server listens on **inside the container** (rarely changed) | `3000` | No |
| `BIND_ADDRESS` | Address the Express server listens on. Unset means all interfaces, and a container needs exactly that: the published port only reaches the app this way, so leave it unset for Docker, Podman, Unraid, TrueNAS and Umbrel. Set it to `127.0.0.1` when Node runs directly on the host behind a reverse proxy on that host. It has to be an IP address: a host name, `localhost` included, is refused at startup, because the MCP bridge would resolve it again on every call and could reach another machine with the caller's credentials. An IPv6 address with a zone ID (`fe80::1%eth0`) is refused at startup: no URL can reach it, so the built-in MCP bridge could never call the API back. Not to be confused with `OIKOS_HTTP_BIND`, which decides where the container engine publishes the port. | all interfaces | No |
| `OIKOS_HTTP_PORT` | Host port that the compose file maps to the container's port 3000. Change this to expose Yuvomi on a different host port; the app inside the container always listens on 3000. | `3000` | No |
| `OIKOS_HTTP_BIND` | Host bind address for the published port (`podman-compose.yml` only). Set to `127.0.0.1` for rootless Podman behind a reverse proxy on the same host. | `0.0.0.0` | No |
| `TZ` | Container timezone (e.g. `Europe/Berlin`). Affects log timestamps and the automated-backup schedule, and is the **default** for the household zone. Since v2.34.0 the household zone is a setting of its own (Settings → Account → Appearance → Region), and where both exist the setting wins: `TZ` lives in the compose file, which is out of reach on Umbrel, TrueNAS and Unraid, and it also drives things that have nothing to do with the family calendar. A household whose admin account is created on the first-run page in the browser gets that setting right away: the page sends the browser's zone and the server stores it (#1607); a browser that reports no usable zone, or only UTC, sends nothing, and an admin account created by the installer leaves the setting empty, so `TZ` applies there. A household set up earlier is not changed; if an admin's browser is in a different zone, the overview asks once whether to use it. Whichever applies is the zone used wherever a time carries none of its own: the calendar day server-side jobs call "today" (upcoming events, countdowns, recurring split expenses, birthdays), events pushed to Google Calendar when the target calendar reports no zone, events pushed to Outlook, events pushed to a CalDAV server (#938 - before that they carried no zone at all, leaving every server free to read them on its own clock), the due times of CalDAV reminders synced into Tasks, and the times in the exported calendar feed (`/feed/calendar/<token>.ics`), which subscribers read in this zone - a wrong zone shifts every appointment for everyone subscribed. **Since v2.36.0 the app's own display follows it too**, so a device travelling in another zone shows the household's clock rather than its own; that half applies only when the setting is set, since `TZ` alone leaves the display on the browser as before. | `UTC` | No |
| `NODE_ENV` | Runtime environment | `production` | No |
| `LOG_LEVEL` | Lowest severity written to the container log (`debug`, `info`, `warn`, `error`). Set to `debug` to see the per-run detail of the calendar, contact and holiday sync, which stays quiet at `info` when a run has nothing to do. | `info` | No |
| `STATIC_BROTLI` | The app's own files (scripts, styles, language files) are compressed once with a high Brotli level and then served from memory: about 5 MB of RAM and, spread over the first requests after a start, some 25 s of CPU on one core in the background. Set to `off` to compress per request at a low level instead, as it was before. Content, `ETag` and `Cache-Control` are the same either way. | `on` | No |
| `TRUST_PROXY` | Number of reverse-proxy hops to trust, or a subnet string (e.g. `1`, `172.16.0.0/12`, `loopback`). The default already trusts a single hop, so `req.ip` returns the real client IP behind one Caddy/Nginx/Traefik proxy without any configuration. Set to `loopback` for direct, proxy-less deployments, or to a subnet/higher hop count behind multiple proxy layers. Numeric values are treated as a hop count; named values (`loopback`, `linklocal`, `uniquelocal`) work as expected. | `1` | No |

### Security

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `SESSION_SECRET` | Secret key for signing session cookies. The placeholder that `.env.example` ships (`REPLACE_WITH_...`) is refused at startup: it is printed in this repository, so anyone who can reach your instance could forge a session cookie and sign in as any user. Generate one with `openssl rand -base64 48`, or leave it unset and Yuvomi generates one on the first start (see [Secrets generated on first start](#secrets-generated-on-first-start)). Changing it later only signs everyone out once. | generated | No |
| `SESSION_SECURE` | Set to `true` when running behind an HTTPS reverse proxy (Caddy, Nginx, Traefik). Leave unset for direct HTTP access (e.g. TrueNAS, bare Docker). | `false` | No |
| `RATE_LIMIT_WINDOW_MS` | Time window for rate limiting (ms) | `60000` | No |
| `RATE_LIMIT_MAX_ATTEMPTS` | Max attempts per window and address on the credential routes: sign-in, the second factor, and password reset. An account also has a limit of its own, whatever address the attempts come from: 25 passwords and 10 second-factor codes in 15 minutes, or five and two times this value where that is more. "Forgot password" accepts 10 requests per name or address in 15 minutes, or two times this value where that is more | `5` | No |
| `PASSKEYS_ENABLED` | `false` hides and disables passkeys. They also need an HTTPS origin in `BASE_URL` (`http://localhost` works for development); see [Passkeys](passkeys.md). | `true` | No |
| `ENABLE_API_DOCS` | In production the `/docs` page returns `404` unless this is `true`; set to `true` to show it to signed-in admins. The OpenAPI document at `/api/v1/openapi.json` and `/openapi.json` stays available to signed-in admins either way. | `false` (`/docs` hidden) | No |
| `MCP_INTERNAL_BASE_URL` | Base URL the built-in MCP endpoint (`/mcp`) uses when its tools call the REST API back over loopback. Only needed when neither default reaches the app. For a [connected AI app](#connect-ai-apps) the step over `BASE_URL` is left out. | `BASE_URL`, otherwise `http://<BIND_ADDRESS>:<PORT>` (`127.0.0.1` while `BIND_ADDRESS` is unset) | No |

Generate a secure `SESSION_SECRET`:

```bash
openssl rand -hex 32
```

### Secrets generated on first start

`SESSION_SECRET` and `DB_ENCRYPTION_KEY` can be left unset. Yuvomi then generates each on the first start (32 random bytes as hex, the same as `openssl rand -hex 32`) and keeps it in a `.secrets/` folder next to the database: `<directory of DB_PATH>/.secrets/<NAME>`, which is `/data/.secrets/SESSION_SECRET` and `/data/.secrets/DB_ENCRYPTION_KEY` in the container. The folder has mode `0700`, each file `0600`, owned by the user Yuvomi runs as. Every later start reads the same files. The log names the variable and the path, never the value.

- **Order.** A value you set wins: `<NAME>` first, then `<NAME>_FILE`, then the stored file, and only then a new one is generated. If you set a value while a stored file exists, the stored file is ignored and the start logs a warning naming it.
- **Existing installations do not change.** The database key is generated only for a new installation - no `yuvomi.db` (or legacy `oikos.db`) at the resolved path yet, and `DB_PATH` is not `:memory:`. A database that already runs without a key keeps running unencrypted; to encrypt it, set a key yourself (see `DB_ENCRYPTION_KEY` below). `SESSION_SECRET` is generated whenever it is missing.
- **What the generated key protects.** It lies on the same volume as the database, so it protects a database file or backup that leaves the machine - a backup copied elsewhere, a file shared by mistake. It does not protect against someone who gets the whole volume: the key is right next to the database. A key of your own through `DB_ENCRYPTION_KEY` or `DB_ENCRYPTION_KEY_FILE`, kept off that volume, is stronger. For the same reason a copy of the whole data folder holds the key and needs the same care as an unencrypted database.
- **Keep a copy of the key.** An admin finds it under **Settings → Household → Backup and restore** (**Show key**). Without it, the backups are unreadable once the volume is lost. When the key comes from your own configuration, that page says so and does not show it.
- **Unencrypted on purpose.** Set `DB_ENCRYPTION_AUTO_KEY=false` before the first start, for development or a test instance. It only stops generating: a key already stored in `.secrets/` is still read.
- **Do not edit or delete the stored files.** An empty or unreadable `.secrets/DB_ENCRYPTION_KEY` stops the start instead of generating a new one, and an encrypted database with no key anywhere stops with a message naming the path. A new key would never open the existing database.

> **For packagers** (NAS catalogs, app stores, one-click templates): you no longer need to ask for these secrets or build them in. Leave both unset and let the first start generate them on the data volume. Never ship a fixed value: a key printed in a template or repository is public and protects nothing.

### Secrets from Files (Optional)

Instead of putting a secret into `.env` or an environment variable, point `<NAME>_FILE` at a file that holds it. The content of the file is used as the value of `<NAME>`, the same convention as the official postgres and mysql images. This fits Docker and Podman secrets, a Vault Agent, or any mounted secret file.

Supported names: `SESSION_SECRET`, `DB_ENCRYPTION_KEY`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_DRIVE_CLIENT_SECRET`, `MS_CLIENT_SECRET`, `OIDC_CLIENT_SECRET`, `APPLE_APP_SPECIFIC_PASSWORD`, `OPENWEATHER_API_KEY`, `FIXER_API_KEY`, `WEBDAV_BACKUP_PASSWORD`, `DOCUMENT_STORAGE_WEBDAV_PASSWORD`, `VAPID_PRIVATE_KEY`, `EMAIL_SMTP_PASS` and `IMMICH_API_KEY`. Each takes a `_FILE` variant, for example `SESSION_SECRET_FILE`.

```yaml
services:
  yuvomi:
    environment:
      SESSION_SECRET_FILE: /run/secrets/session_secret
      DB_ENCRYPTION_KEY_FILE: /run/secrets/db_encryption_key
    secrets: [session_secret, db_encryption_key]

secrets:
  session_secret:
    file: ./secrets/session_secret
  db_encryption_key:
    file: ./secrets/db_encryption_key
```

- Set either `<NAME>` or `<NAME>_FILE`, not both: the start stops with a message naming the variable.
- A missing, unreadable or empty file stops the start. There is no silent fallback, because for `DB_ENCRYPTION_KEY` that would start on a new, unencrypted database.
- Line breaks at the end of the file are ignored; everything else, spaces included, belongs to the value. Keep a copy of the database key elsewhere: it cannot be recovered or changed on an existing database.
- Remove the matching `<NAME>=` lines from `.env`.
- This is for setups where you write the compose file yourself (Docker Compose, Podman, Quadlet). On
  TrueNAS and Unraid you can add the `_FILE` variants as an extra variable: those descriptors leave
  the secret empty unless you fill it in, and an empty value counts as unset. On Portainer add the
  line to the stack's `environment:` list as well - a variable typed only into the form does not
  reach the container. Umbrel is the exception - it sets both secrets from `APP_SEED`, so adding
  `SESSION_SECRET_FILE` there stops the start.

**File permissions.** The file is read by the user the app runs as, not by root: the image's entrypoint switches to `node` (uid 1000) before the server starts, and TrueNAS starts the container as uid 568 from the outset. This differs from the postgres image, which reads its secret files as root. A file that belongs to root with mode `600` therefore stops the start with `EACCES`. With Docker Compose the secret is a bind mount that keeps the owner and mode from the host, so create the file under `umask 077` and hand it to that uid:

```bash
mkdir -p secrets
(umask 077; printf '%s' "$(openssl rand -hex 32)" > secrets/db_encryption_key)
sudo chown 1000:1000 secrets/db_encryption_key   # 568:568 on TrueNAS
```

Without `umask 077`, a plain `printf ... >` creates a file every user on the host can read; the start then logs a warning naming the variable, the path and the mode. Podman and Docker Swarm mount their secrets read-only and readable (`0444`) inside the container, so there is nothing to change there and no warning. Kubernetes secret volumes default to `0644` and do get the warning: set `defaultMode: 0440` together with `fsGroup: 1000` on the pod.

### Web Push (Optional)

Push notifications deliver due reminders to a device as system notifications even when the app
is closed. **Requires HTTPS** (the Push API and service workers only work over a secure origin —
see [HTTPS / Reverse Proxy](#https--reverse-proxy-nginx)). Each device opts in under
Settings → Account → Notifications.

Admins can also add household Gotify, ntfy, generic HTTP webhook or email channels on the same
settings page. These channels are configured in the UI and do not require environment variables. The
Yuvomi backend container or host must be able to reach the configured base URL. HTTPS is recommended;
HTTP is accepted as well.

Since v2.64.1 a channel URL must also resolve to a public address, like every other outbound
integration. A private or local target - a Gotify or ntfy container in the same Docker network, a
Home Assistant webhook in the LAN - is refused when the channel is saved, with a message naming the
switch that allows it: `NOTIFICATION_ALLOW_PRIVATE_NETWORK=true` (see
[the private-network switches](#calendar-subscriptions--ics-feeds-optional)). Delivery repeats the
check for every connection it opens, redirects included. A LAN channel created before that release
stops delivering until the switch is set, and records the reason on the channel.

An **email** channel is the exception: it has no base URL and no credentials of its own. It reuses
the app-wide SMTP access that already sends password resets and invitations, so configure
Settings → Household → Email (or `EMAIL_SMTP_*`) first - the provider list marks email as not ready until you
have. Each channel holds one recipient address; add a second channel for a second recipient. Set
`BASE_URL` if you want the reminder mails to carry a link back into the app.

A webhook channel posts JSON to any endpoint, with an optional write-only Bearer token. If the
receiver expects a body of its own shape - Discord and Slack do - a payload template produces it
without needing a service-specific adapter; see the
[notification webhook guide](notification-webhooks.md).

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `VAPID_PUBLIC_KEY` | VAPID public key. Auto-generated on first use and stored in the database if unset. | auto | No |
| `VAPID_PRIVATE_KEY` | VAPID private key. Set together with the public key to pin a fixed pair across redeployments. | auto | No |
| `VAPID_SUBJECT` | Contact URI (`mailto:` address or `https:` origin) sent to push services. Must be routable — Apple rejects a `localhost`, `.local` or otherwise unreachable subject with `403 BadJwtToken`, which disables push on iOS while Android keeps working. Falls back to the sender address from Settings → Household → Email, then to `BASE_URL`, then to a placeholder. | derived, see description | No |

Generate a fixed key pair (optional):

```bash
npx web-push generate-vapid-keys
```

#### iOS and iPadOS

Apple applies extra restrictions that do not exist on Android or desktop browsers:

- **iOS/iPadOS 16.4 or newer** is required.
- **The app must be installed to the Home Screen.** iOS delivers Web Push only to installed
  home-screen web apps, never to a Safari tab. Open Yuvomi in Safari, then Share ->
  "Add to Home Screen".
- **Enable the toggle from inside the home-screen app.** The push subscription belongs to that
  installation, so a toggle enabled in a Safari tab does not carry over.
- **The certificate must be one iOS trusts.** A self-signed certificate or a private CA without an
  installed profile stops the service worker from registering, which silently disables push. A
  plain `http://` LAN address does not work either.
- **Check iOS Settings -> Notifications -> Yuvomi**: "Allow Notifications" must be on, and a Focus
  mode must not be filtering the app.
- **The server needs outbound access to `web.push.apple.com`.** In LAN-only or egress-filtered
  deployments the send fails server-side.
- **The VAPID subject must be routable.** Apple validates the contact URI in the signed token and
  answers `403 BadJwtToken` when it cannot be reached, so push fails on iOS while Android continues
  to work. Yuvomi derives a usable value from the sender address saved under Settings → Household →
  Email (SMTP) (not from `EMAIL_FROM_ADDRESS`) or from `BASE_URL`; set
  [`VAPID_SUBJECT`](#web-push-optional) explicitly if neither is configured.

If a test notification does not arrive, the server log is the authoritative source. Successful
sends are silent; failures are logged as `Push send failed (host=... status=... body=...)` (module `Push`),
where `host` identifies the push service (`web.push.apple.com` for iOS) and `status`/`body` carry
that service's rejection reason. A rejected token additionally logs `sub=...` plus a line naming
the subject as the likely cause.

A subscription the server no longer knows about (removed after the push service reported it gone,
or lost in a database restore) repairs itself: the app re-registers an existing subscription on
every start, and the test button re-registers and retries once before reporting a failure.

### Email / SMTP (Optional)

Configuring an outgoing SMTP server enables three things: the self-service **"Forgot password"**
flow on the login page (without it, only an admin can reset another user's password), **email as a
household notification channel** next to Gotify, ntfy and webhooks, and **sending a shopping list**
to whichever household member is doing the run. All three share one SMTP configuration - there is
no second set of credentials per channel. Set `BASE_URL` as well if you want reminder mails to
carry a link back into the app; without it they arrive without one rather than with a dead one.
Can also be configured in Settings → Household → Email. Precedence is per field, like WebDAV document storage
below: every non-empty environment value overrides only its corresponding database value and
makes exactly that field read-only in the settings UI; empty values fall back to the database.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `EMAIL_SMTP_HOST` | SMTP server hostname. | - | No |
| `EMAIL_SMTP_PORT` | SMTP server port. | `587` (`465` with `ssl`) | No |
| `EMAIL_SMTP_SECURE` | Connection security: `ssl`, `starttls`, or `none`. `none` sends unencrypted and never switches to STARTTLS, even when the server offers it (for an internal relay on port 25). | `starttls` | No |
| `EMAIL_SMTP_USER` | SMTP auth username. | - | No |
| `EMAIL_SMTP_PASS` | SMTP auth password. | - | No |
| `EMAIL_FROM_ADDRESS` | Sender email address. | - | No |
| `EMAIL_FROM_NAME` | Sender display name. | `Yuvomi` | No |
| `BASE_URL` | Absolute origin used to build password-reset links, invitation links in emails, and calendar export-feed URLs, e.g. `https://yuvomi.example.com`. **Required for password-reset and invitation emails to be sent** - the request `Host` header is never trusted as a fallback, to prevent reset-link poisoning. The invite link shown in the admin UI works without it (it is built from the browser's origin); the export feed falls back to the request's protocol/host when unset. [AI apps](#connect-ai-apps) can only connect if it is a public `https://` address without a path. | - | No* |

\* Not required to start Yuvomi. Without it (or without SMTP configured) the self-service reset
cannot deliver a mail, so the login page hides the "Forgot password" link entirely rather than
offering a dead end — an admin can still reset a member's password directly under
Settings → Household → Members.

The "Test connection" button in Settings → Household → Email verifies the SMTP connection and
sends a probe email to the signed-in admin's own linked address. The SMTP password is never
returned by the API once saved; it is stored in the database the same way as other integration
credentials (e.g. the Apple app-specific password), with encryption-at-rest available via the
optional `DB_ENCRYPTION_KEY`.

### Immich Photo Screensaver (Optional)

Connect a self-hosted Immich server under **Settings → Household → Photos and weather → Immich** to show random
photos after five minutes without activity; each device can choose its own delay under **Settings →
Account → This
device**. The administration page can test the connection and
open an immediate preview. An optional album UUID limits the selection; otherwise Yuvomi uses the
whole accessible library. The Immich API key needs `asset.read` and `asset.view` permissions, also for an
album; the user of the key needs access to it. A shared album shows the photos of everyone who
added some.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `IMMICH_URL` | Immich server root or URL ending in `/api` | — | No |
| `IMMICH_API_KEY` | Immich API key with asset read/view permissions | — | No |
| `IMMICH_SCREENSAVER_ALBUM_ID` | Optional album UUID used as the photo source | Entire accessible library | No |
| `IMMICH_ALLOW_PRIVATE_NETWORK` | Allow a private/local network address for the Immich server entered in Settings; `false` allows public addresses only (`true`/`false`). An address in `IMMICH_URL` is always allowed | `true` | No |

Non-empty environment values override their corresponding database values and make those fields
read-only in Settings. The API key is never returned to the browser. Keys saved in Settings are
encrypted at rest when `DB_ENCRYPTION_KEY` is enabled. See the dedicated
[Immich screensaver guide](immich-screensaver.md) for setup, Docker networking, preview behavior,
security, and troubleshooting.

### Gravatar Profile Picture (Optional)

Off unless you set `GRAVATAR_BASE_URL`: while it is empty nothing is sent and the button is not
shown. To opt in, set it to `https://gravatar.com/avatar/` or to a Libravatar mirror. A household
member can then fetch the picture that the service holds for their saved email address under
**Settings → Account → Use my Gravatar**. The server fetches it once, on that click, and stores it
exactly like an uploaded picture; nothing is fetched again later. Split-expense guests do not get
the button. Only a SHA-256 hash of the lowercased address, this server's IP and its User-Agent
reach the service, never the address itself. The hint under the button and the error messages
name the service by the host name of the URL you set, so with a mirror they name the mirror. The fetch uses HTTPS only, follows at most five
redirects, refuses private network targets, times out after 8 seconds and accepts at most 512 KiB
of PNG, JPEG or WebP. Only A-Z is lowercased (the same key as the email matching,
`emailMatchKey`), while Gravatar lowercases everything: an address with a non-ASCII capital
letter hashes differently from Gravatar and gets "no picture".

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `GRAVATAR_BASE_URL` | Base URL the avatar hash is appended to, e.g. `https://gravatar.com/avatar/` or a Libravatar-compatible mirror (`https://` and a public host). Unset or empty switches the import off: no button, and the route answers `404` with `reason: "gravatar_disabled"` | (empty = off) | No |

### Database & Storage

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `DB_PATH` | Path to the SQLite database file inside the container | `/data/yuvomi.db` | No |
| `DB_ENCRYPTION_KEY` | SQLCipher AES-256 key for encryption at rest. Leave it unset and a **new** installation generates one on its first start (see [Secrets generated on first start](#secrets-generated-on-first-start)); an existing database without a key stays unencrypted. Once set there is no way back: it cannot be recovered and cannot be changed on an existing database. The placeholder that `.env.example` ships (`REPLACE_WITH_...`) is refused on a fresh install, because it is printed in this repository and would protect nothing. | generated on a new installation | No, but strongly recommended |
| `DB_ENCRYPTION_AUTO_KEY` | `false` stops a new installation from generating `DB_ENCRYPTION_KEY`, for a deliberately unencrypted database (development). It only prevents generating: a key already stored in `.secrets/` is still read. | `true` | No |
| `DB_ALLOW_NEWER_SCHEMA` | Emergency switch, normally unset. An older Yuvomi refuses to start on a database a newer version has opened (see [Going back](#going-back)); `1` starts it anyway, at your own risk, with a warning on every start. | - | No |
| `DATA_DIR` | Host directory mounted at `/data` inside the container (set in `.env` or `docker-compose.yml`). | `./data` | No |
| `MODULES_DIR` | Host directory mounted at `/app/modules` inside the container - the drop-in folder for [third-party modules](../MODULES.md). Like `BACKUP_DIR`, the app also reads this name itself as the directory *inside* the container, which is why `docker-compose.yml`, `podman-compose.yml` and the Quadlet pin it to `/app/modules` there. With Compose the value in `.env` therefore only moves the mount source; the Quadlet keeps its host folder in the unit file, and Portainer uses a named volume. | `./modules` | No |
| `MODULES_ALLOW_WEB_INSTALL` | Let an admin install third-party modules from Settings (ZIP upload or GitHub URL) into that folder (`true`/`false`). What it opens: an admin in a browser session can put same-origin script on the server without any file access, and what it writes stays after the session ends. A module installed that way stays off until an admin approves it in a browser session, and the web interface deletes only what it installed. Off by default: modules are then copied into the folder by hand, as described in [MODULES.md](../MODULES.md). | `false` | No |
| `BACKUP_DIR` | In `.env`/`docker-compose.yml`: the **host** directory mounted at `/backups`. Inside the container the app reads the same name as the **container** path it writes to - the compose files pin it to `/backups`, and the image defaults to `/backups` as well. Only override it inside the container if you mount your backup volume somewhere else. | `./backups` (host) / `/backups` (container) | No |

> **Where the backups go.** There is no `BACKUP_DIR` in the setup wizard, and that is deliberate.
> Unlike `DATA_DIR`, which exists only as a Compose substitution for the mount source, `BACKUP_DIR`
> and `MODULES_DIR` are also read by the application itself - and there they mean the directory
> *inside* the container. A host path such as `./backups` in your `.env` therefore resolves to
> `/app/backups` in the container, outside the mounted volume and not writable, which is why every
> deployment descriptor pins it to `/backups`. To keep the backups on a NAS array, change the
> **mount source**, not the variable:
>
> ```yaml
> volumes:
>   - /mnt/user/appdata/yuvomi/data:/data
>   - /mnt/array/yuvomi-backups:/backups   # host side is yours to choose
> ```
>
> The same applies to the module drop-in folder at `/app/modules`.

Generate a secure `DB_ENCRYPTION_KEY`:

```bash
openssl rand -hex 32
```

> **Warning**: If you lose this key, you cannot access your database. Keep a backup of your `.env` file in a safe place.

> **The placeholder is not a key.** `.env.example` ships
> `DB_ENCRYPTION_KEY=REPLACE_WITH_A_STRONG_ENCRYPTION_KEY`, not an empty line. Copying the file and
> starting without editing it would encrypt the database against a constant that is printed in this
> repository. A fresh installation therefore refuses to start with that value and tells you the ways
> out: put a real key in, or delete the line and let Yuvomi generate one - and to run unencrypted,
> delete the line and set `DB_ENCRYPTION_AUTO_KEY=false`. An installation that already runs on
> the placeholder keeps starting - taking a working instance away would not undo anything - and gets
> a warning with the rotation steps on every start instead.

### Local Folder Document Storage (Optional)

Instead of storing document binaries inside SQLite (or on WebDAV), you can write newly uploaded
document files to a plain host folder mounted into the container. This keeps the database small and
lets other self-hosted tools share the same files directly. It is configured purely through the
deployment environment (a mount, analogous to the data and backup folders) and, when enabled, takes
precedence over WebDAV. Existing database/WebDAV documents are not migrated and remain readable; a
write failure (e.g. a read-only mount) fails the upload loudly rather than silently falling back.

Mount a host directory to the container path and enable the backend:

```yaml
# docker-compose.yml
volumes:
  # Both ends come from the .env, so changing the container path moves the mount with it
  - ${DOCUMENT_STORAGE_LOCAL_DIR:-./documents}:${DOCUMENT_STORAGE_LOCAL_PATH:-/documents}
environment:
  - DOCUMENT_STORAGE_LOCAL_ENABLED=true
  - DOCUMENT_STORAGE_LOCAL_PATH=/documents
```

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `DOCUMENT_STORAGE_LOCAL_ENABLED` | Write new document files to the mounted folder (`true`/`false`) | `false` | No |
| `DOCUMENT_STORAGE_LOCAL_PATH` | Container path for document files | `/documents` | No |
| `DOCUMENT_STORAGE_LOCAL_DIR` | Compose-only: host folder mounted to `DOCUMENT_STORAGE_LOCAL_PATH` | `./documents` | No |

> Ensure the mounted folder is writable by the container (adjust ownership/permissions as needed).

> Files in this folder are not part of a database backup, so include it in your host-level backups:
> a database backup holds only the document metadata.

> **`_DIR` and `_PATH` are the two ends of one mount and must match.** If `DOCUMENT_STORAGE_LOCAL_PATH`
> points at a path nobody mounted, uploads still succeed: the folder is created inside the container
> layer and the files are gone on the next `pull && up -d`, while the database keeps referencing them.
> Since v2.9.0 the server checks this at startup and warns when the folder is missing or not writable,
> naming the path it looked for. The image ships an empty `/documents` folder, though, so on the
> default path the folder exists even with nothing mounted on it; inside a container the check
> therefore also warns when the path is not on a volume or bind mount, using the same rule as the
> modules folder (see [MODULES.md](../MODULES.md)). Where the mount table cannot be read, the check
> stays quiet, so a silent start there proves nothing about the mount.

### Upload Size

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `MAX_UPLOAD_MB` | Largest single upload in megabytes, shared by documents, calendar attachments and housekeeping receipts. Supported range 1-100; values outside it are clamped, anything unparseable falls back to the default. The interface reads this value too, so hints and error messages name whatever you configure. | `5` | No |

> **Why there is a ceiling at all.** The request body is buffered in memory before any route sees
> it, and a file travels as base64, which adds a third to its size. The limit therefore protects the
> process, not the disk: on a small single-board machine a very large value can end the container
> mid-upload. Raise it to what your documents actually need rather than to the largest number that
> seems safe.

### WebDAV Document Storage (Optional)

Admins can configure **Settings → Modules → Documents → Document storage** as the global destination for all
new document files, including calendar attachments. Existing local documents are not migrated.
Uploads fail closed: if WebDAV cannot accept the file, Yuvomi rejects the upload instead of silently
storing it in SQLite. Disabling WebDAV changes only future uploads; existing WebDAV documents remain
readable and deletable.

The settings UI and the environment use hybrid per-field precedence. Every non-empty environment
value below overrides only its corresponding database value and makes that field read-only in the
UI. Empty values fall back to the database configuration.

For SSRF protection, URLs entered through the admin UI must resolve only to public network
addresses. Private, loopback, link-local, and internal DNS targets are rejected and rechecked when
the connection is opened. To use a trusted WebDAV server on the local network, either configure
`DOCUMENT_STORAGE_WEBDAV_URL` through the deployment environment (env-provided URLs are trusted and
may be private), or set `DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK=true` to lift the check for
UI-managed URLs as well. Only enable the opt-in in controlled environments.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `DOCUMENT_STORAGE_WEBDAV_ENABLED` | Use WebDAV for new document files (`true`/`false`) | `false` | No |
| `DOCUMENT_STORAGE_WEBDAV_URL` | HTTP(S) WebDAV server URL | — | No |
| `DOCUMENT_STORAGE_WEBDAV_USERNAME` | Basic Auth username | — | No |
| `DOCUMENT_STORAGE_WEBDAV_PASSWORD` | Basic Auth password or app password | — | No |
| `DOCUMENT_STORAGE_WEBDAV_PATH` | Base folder for document objects | `yuvomi-documents` | No |
| `DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK` | Allow private/local network WebDAV targets (e.g. Nextcloud in the same Docker network); lifts SSRF protection (`true`/`false`) | `false` | No |

When WebDAV documents already exist, changing the URL, username, password, or base path requires an
explicit confirmation and a successful read test against an existing object. Required connection
data cannot be removed while those documents exist. The connection test performs a temporary
PUT/GET/DELETE roundtrip in the target folder.

> **Important backup boundary:** SQLite/database backups do **not** contain document binaries stored
> on WebDAV. Back up the WebDAV target separately and retain it together with the corresponding
> database backup.

### Google Drive Document Storage (Optional)

Google Drive is a separate Documents OAuth connection, even when it reuses the same Cloud Console
client ID and secret as Google Calendar. Enable the **Google Drive API**, add the exact redirect URI
`https://<YOUR-DOMAIN>/api/v1/documents/storage/google-drive/callback`, and configure the variables
below. Yuvomi requests only `https://www.googleapis.com/auth/drive.file`; it cannot browse arbitrary
Drive files and never creates public permissions.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `GOOGLE_DRIVE_CLIENT_ID` | Optional Drive-specific OAuth client ID; set together with the secret | Reuses `GOOGLE_CLIENT_ID` | No |
| `GOOGLE_DRIVE_CLIENT_SECRET` | Optional Drive-specific OAuth client secret | Reuses `GOOGLE_CLIENT_SECRET` | No |
| `GOOGLE_DRIVE_REDIRECT_URI` | Exact Drive Documents callback URL | — | Yes when Drive is configured |

After deployment, open **Settings → Modules → Documents → Document storage**, connect Google Drive, test the
connection, then explicitly select Google Drive as the upload destination. Connecting does not
activate it. New files are placed in the visible private `Yuvomi/Documents` folder; the opaque Drive
file ID is stored in SQLite. The environment-managed local-folder backend still takes precedence.

Drive access and refresh tokens use Drive-specific database records and never the Calendar token
keys. They are encrypted at rest only when `DB_ENCRYPTION_KEY` enables SQLCipher; otherwise they are
stored as plaintext in SQLite, so database encryption is strongly recommended. Reconnection validates
the candidate account and an existing Drive-backed file before replacing working credentials.
Disconnect is blocked while Drive is selected or Drive-backed rows exist, and it removes only local
Drive token state without revoking shared Google credentials.

> **Access and backup boundary:** Yuvomi visibility settings only control access through Yuvomi.
> Anyone with access to the connected Google Drive folder can view all files stored there. SQLite backups contain
> metadata and Drive file IDs, not binaries. Back up or export the Drive folder separately and restore
> it with the matching database.

### Weather (Optional)

The weather widget defaults to **Open-Meteo** — free, ECMWF-backed, and requiring **no API key**. Just set your coordinates (find them on [openstreetmap.org](https://www.openstreetmap.org) or Google Maps). You can also configure this in-app under **Settings → Household → Photos and weather → Household weather** (admin only), which takes precedence over the environment variables and acts as the household default. There you can search for the place by name instead of looking up coordinates: the search runs through your Yuvomi server at Open-Meteo, and only the place name leaves it. While no location is saved there, that page names the weather configured through the environment variables and shows its location and units read-only; removing a saved location hands over to the environment variables again. Any user can additionally set their own personal location under **Settings → Account → My Weather**, which overrides the household default just for their own dashboard widget.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `WEATHER_LAT` | Latitude of your location (e.g. `52.52`) | - | No |
| `WEATHER_LON` | Longitude of your location (e.g. `13.41`) | - | No |
| `WEATHER_CITY` | Display name shown on the widget (e.g. `Berlin`) | - | No |
| `WEATHER_UNITS` | Unit system (`metric` or `imperial`) | `metric` | No |

**OpenWeatherMap (legacy, optional).** Existing setups using an OpenWeatherMap API key keep working — these variables are still read when the Open-Meteo coordinates above are not set. One difference is visible on the dashboard: the card shows today's high and low under the current temperature on Open-Meteo only. OpenWeatherMap returns a three-hour list rather than daily aggregates, and that list starts at the next step - by the afternoon today's bucket is missing the morning, so its maximum can fall below the current reading standing right beside it. The line is left off rather than filled with a range that is only sometimes a range.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `OPENWEATHER_API_KEY` | API key from [openweathermap.org](https://openweathermap.org/api) | - | No |
| `OPENWEATHER_CITY` | City name for weather display | `Berlin` | No |
| `OPENWEATHER_UNITS` | Unit system (`metric` or `imperial`) | `metric` | No |
| `OPENWEATHER_LANG` | Fallback language for weather descriptions, as an OpenWeatherMap code (`en`, `de`, `zh_tw`, ...). The dashboard asks in each member's app language; this value applies only when OpenWeatherMap does not offer that language (Filipino) or a request names none. A code OpenWeatherMap does not list is ignored, and English is used instead. | `en` | No |

### Calendar Subscriptions — ICS Feeds (Optional)

ICS calendar subscriptions are added in the UI. For SSRF protection, feed URLs must use `https://`
and resolve only to public network addresses; `http://`, private, loopback, link-local, and internal
DNS targets are rejected. To subscribe to a feed on your local network (e.g. Sonarr/Radarr/Home
Assistant, or a self-hosted calendar behind an internal DNS name), set the opt-in below. Only enable
it in controlled environments. The other integrations that reach a URL you enter carry a switch of
the same kind, listed in the same table.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK` | Allow `http://` and private/local network ICS feeds; lifts SSRF protection (`true`/`false`) | `false` | No |
| `RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK` | Allow private/local network recipe provider (Mealie/Tandoor) targets, including a base URL that is itself a private IP such as `http://192.168.x.x` (needed for those since v2.64.1); lifts SSRF protection (`true`/`false`). A plain `http://` base URL is accepted without it | `false` | No |
| `WASTE_SOURCE_ALLOW_PRIVATE_NETWORK` | Allow `http://` and private/local network waste collection URL sources; lifts SSRF protection (`true`/`false`). Without it a source URL must use `https://` and resolve to a public address | `false` | No |
| `NOTIFICATION_ALLOW_PRIVATE_NETWORK` | Allow private/local network notification channel targets (Webhook, Gotify, ntfy); lifts SSRF protection (`true`/`false`) | `false` | No |
| `DMS_ALLOW_PRIVATE_NETWORK` | Allow private/local network document management targets (Paperless-ngx, Papra); `false` enforces SSRF protection (`true`/`false`) | `true` | No |

> **Note the inverted default.** Three switches in this family default to `true`:
> `DMS_ALLOW_PRIVATE_NETWORK`, `WEBDAV_BACKUP_ALLOW_PRIVATE_NETWORK` (see
> [Automated Backups](#automated-backups-optional)) and `IMMICH_ALLOW_PRIVATE_NETWORK`. A document management
> system, a NAS for the backups and an Immich server normally sit on the same LAN or Docker network
> as Yuvomi, so blocking private targets by default would break virtually every existing connection.
> Set a switch to `false` to enforce the same protection the other integrations have; only an
> explicit `false` or `0` switches it on, so a typo leaves a working setup working. For the backup,
> Immich and the document management systems, link-local addresses (`169.254.0.0/16`, `fe80::/10`),
> where cloud hosts serve their credentials, are blocked in every setting.
>
> **Connections that lead home.** A calendar, contact or document management server on a public
> address cannot forward Yuvomi to an address in your home network. If yours does (split DNS, for
> example), enter the home network address itself in the account. An account entered with `https://`
> is never asked over `http://`.

### Google Calendar Sync (Optional)

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `GOOGLE_CLIENT_ID` | OAuth 2.0 Client ID from Google Cloud Console | - | Yes when Google sync is used |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 Client Secret | - | Yes when Google sync is used |
| `GOOGLE_REDIRECT_URI` | OAuth callback URL, `https://<YOUR-DOMAIN>/api/v1/calendar/google/callback`. Yuvomi does not derive it, so it has to be set | - | Yes when Google sync is used |

The three variables belong together. As long as one of them is empty, the settings page shows
"Not configured (missing .env variables)" instead of the connect button, and for an admin the
Google card under **Settings → Modules → Calendar sync → More providers** turns into a short setup
guide: which of the three variables are still missing (names only, never values), the redirect URI
to register at Google with a copy button (the value of `GOOGLE_REDIRECT_URI` when it is set,
otherwise the address the admin is using, with a warning when Google would refuse it), the steps
below in short, and the ways to get a Google calendar in without any Google setup: subscribe to its
secret address in iCal format (read only) or import it once as an `.ics` file.

**Setting it up at Google.** Google renames the pages of its console from time to time, so the steps
below say what has to exist rather than where to click; the current click path is in Google's own
guide, [Using OAuth 2.0 for Web Server Applications](https://developers.google.com/identity/protocols/oauth2/web-server).

1. In the Google Cloud console, create a project (or pick an existing one) and enable the
   **Google Calendar API** for it.
2. Configure the OAuth consent screen of that project. Outside a Google Workspace organization the
   user type is **External**. While the publishing status is **Testing**, only the Google accounts
   listed as test users can connect, so add the account whose calendars you want to sync.
3. Create an OAuth client of the type **Web application** and add
   `https://<YOUR-DOMAIN>/api/v1/calendar/google/callback` as an authorized redirect URI. Google
   compares scheme, case and trailing slash exactly, and accepts only HTTPS addresses with a host
   name, not a raw IP address (`localhost` is exempt); see
   [Google's rules for redirect URIs](https://support.google.com/cloud/answer/15549257).
4. Put the client ID and the client secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, set
   `GOOGLE_REDIRECT_URI` to the same string as in step 3, and restart Yuvomi.

**Connecting.** Sign in to Yuvomi as an admin, under the address that is in the redirect URI, and
choose **Connect with Google** under **Settings → Modules → Calendar sync**. Only an
admin sees that button. Google's answer is matched against the session of the browser that started
the request, so starting from another address (the LAN IP instead of the domain, for example) ends
back on the settings page with an error. After connecting, tick the calendars to sync under
"Synced calendars" on the same page. Nothing is imported before a calendar is ticked, and ticking
one starts a sync right away.

The sync runs both ways:
events created, edited, deleted, or moved to another calendar in Yuvomi are applied in Google as
well, and changes made in Google flow back. A new event only goes to Google when a Google calendar
is chosen as its **Sync target** in the event form; with "Store locally only" it stays in Yuvomi.
Outbound changes are attempted immediately and retried
by the next sync run (`SYNC_INTERVAL_MINUTES`) if Google is unreachable. A calendar is only written
to when the connected account has write access to it, and the **Read-only** switch stops
Yuvomi from changing anything in Google while still importing normally.

One Google account can be connected per installation; the calendars on offer are the ones in that
account's Google calendar list. If Google returns no refresh token when connecting, the connection
fails: remove Yuvomi's access in the settings of that Google account and connect again. And while
the consent screen is in the publishing status Testing, Google lets the authorization, refresh
token included, expire seven days after consent, so Yuvomi has to be connected again every week.
Once Google refuses the token, the Google card under Settings shows "Sign-in expired - please
reconnect" with a **Reconnect** button, and syncing pauses until you connect again; a redeploy
does not cause this, the token lives in the database. Google documents this expiry for the Testing status only
([Manage App Audience](https://support.google.com/cloud/answer/15549945)); a project switched to
"In production" may show Google's unverified-app warning when connecting.

Recurring appointments are imported as one series with its repeat rule, and cancelled or moved
occurrences are carried over individually. Upgrading to v1.56.0 makes the first sync run read every
enabled calendar in full once, which takes longer than usual and then returns to the normal
incremental runs. That run also merges appointments that earlier versions had stored as separate
occurrences back into their series; an occurrence you had assigned to someone or given its own
colour is kept as a separate entry instead.

Reminders are not part of the sync. Yuvomi does not import the notifications set on an event in
Google and sends none of its own, so editing an event in Yuvomi leaves its notifications in Google
as they were. Reminders in Yuvomi are set in Yuvomi for each person and delivered by Yuvomi itself.

### Outlook Calendar Push — Microsoft Graph (Optional)

One-way push **Yuvomi → Outlook.com** for personal Microsoft accounts (outlook.com, hotmail.com, M365 Family). Outlook.com does not support CalDAV, so this provider uses the Microsoft Graph API. Yuvomi stays the source of truth: pushed events are created/updated/deleted in Outlook, and every sync run also checks the pushed events for remote drift (one cheap `changeKey` listing per calendar) — events edited in Outlook are reset to the Yuvomi state, events deleted in Outlook are re-created. Multiple family accounts can be connected.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `MS_CLIENT_ID` | Application (client) ID of your Entra ID app registration | - | No |
| `MS_CLIENT_SECRET` | Client secret of the app registration | - | No |
| `MS_REDIRECT_URI` | OAuth callback URL, `https://<YOUR-DOMAIN>/api/v1/calendar/outlook/callback`. Yuvomi does not derive it, so it has to be set | - | Yes when the Outlook push is used |

**Entra ID app registration (free of charge, but a directory is required):**

> Microsoft has deprecated creating app registrations *outside a directory* — signing in to Entra with a bare personal account shows a blocking notice. You need an Entra tenant to hold the app: sign up for a **free Azure account** (creates a "Default Directory"; identity verification asks for a credit card, but the app registration and Graph calls stay free). The M365 Developer Program alternative is restricted to Visual Studio Professional/Enterprise subscribers and Microsoft partners. Your family's personal accounts do **not** need to join the tenant — it only hosts the app registration.

1. Sign in at [entra.microsoft.com](https://entra.microsoft.com) with the account that owns the tenant → **Identity → Applications → App registrations → New registration**.
2. Name: e.g. `Yuvomi Calendar Push`. Supported account types: **"Personal Microsoft accounts only"**.
3. Platform: **Web**, redirect URI: `https://<YOUR-DOMAIN>/api/v1/calendar/outlook/callback` (must be HTTPS, or `http://localhost:3000/...` for local testing). This must match `MS_REDIRECT_URI` exactly.
4. After creation, copy the **Application (client) ID** → `MS_CLIENT_ID`.
5. **Certificates & secrets → New client secret** → copy the secret **Value** (shown only once) → `MS_CLIENT_SECRET`. Note the expiry (max. 24 months) — you must create a new secret before it expires.
6. API permissions are requested dynamically via OAuth scopes (`Calendars.ReadWrite`, `User.Read`, `offline_access` — delegated); no admin consent is needed for personal accounts.
7. Set the three `MS_*` variables in `.env`, restart Yuvomi, then connect each family member's account under **Settings → Modules → Calendar → Calendar sync → More providers → Outlook** (admin only).
8. After connecting, no calendars are enabled yet. Recommended setup: create a **dedicated calendar in Outlook** (e.g. "Yuvomi"), refresh the calendar list, pick it as the **auto-sync target calendar**, and choose which family member the account belongs to — from then on all Yuvomi events visible to that person are pushed there automatically, with assigned members appended to the title (`Dinner (Anna, Ben)`). Alternatively (or additionally), individual events can pick an explicit Outlook target in the event dialog; an explicit target overrides the auto-sync calendar for that event.

**Limitations (one-way push):** recurring events support Yuvomi's RRULE subset only; excluded single occurrences (EXDATE) are not propagated; no attendees, reminders, attachments, or colors. **Times follow the household zone since v2.34.0 (#829)** - until then `Europe/Berlin` was hard-coded here, justified as parity with the Google outbound sync although that one already read the target calendar's own zone and only fell back to `TZ`; a household in Toronto pushed every appointment six hours out. Refresh tokens for personal accounts expire after ~90 days of inactivity — the account then shows a "reconnect" button.

### Apple Calendar Sync — Legacy Single-Account (Optional)

> **Note:** Since v0.44.0, multi-account CalDAV (iCloud, Nextcloud, Radicale, Baikal) is managed through **Settings → Modules → Calendar → Calendar sync** in the UI. These env vars configure a single Apple CalDAV account at startup and remain supported for backwards compatibility.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `APPLE_CALDAV_URL` | CalDAV server URL. Only needed for a server other than iCloud: name and password are enough to start the sync, in both directions | `https://caldav.icloud.com` | No |
| `APPLE_USERNAME` | Apple ID email | - | No |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password (generate at [account.apple.com](https://account.apple.com/) > Sign-In and Security > App-Specific Passwords) | - | No |

This connection uploads only events that everyone in the family can see. Private events and events
for assignees only stay in Yuvomi. An event that is already in iCloud stays there when you limit who
can see it; the event form offers to remove it. To have such events on your own devices, add your
calendar server as a CalDAV account and choose it as the event's sync target.

### Sync

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `SYNC_INTERVAL_MINUTES` | Sync interval in minutes for calendars and contacts | `15` | No |

CalDAV and iCloud sync both ways: events created, edited, deleted, or moved to another calendar in
Yuvomi are applied on the server as well, and changes made there flow back. An outbound change is
attempted right when you save and retried by the next sync run if the server cannot be reached.
Editing preserves everything the server holds that Yuvomi does not — attendees, alarms, categories
and exceptions of a recurring series stay untouched. Alarms are not imported, though, and Yuvomi
writes none of its own: an event it creates on the server carries no alarm, and reminders set in
Yuvomi are delivered by Yuvomi only. Events that were already synced before the
upgrade to v1.52.0 need one sync run before edits and deletions can reach them.

### Two-Factor Authentication (Optional)

Nothing to configure — there is no environment variable, and Yuvomi never reaches the network for
this. Each member turns it on for themselves under **Settings → Account → Account**: scan the QR
code with any authenticator app (or type the secret by hand), enter the six-digit code once, and
store the ten recovery codes that appear. They are shown exactly once; afterwards the server only
holds their hashes.

Signing in then asks for the code after the password. A recovery code works in its place — each one
once — for the case where the device is gone.

**Turning it off asks for a code, not the password.** Against a hijacked session only the second
factor helps, and accounts that sign in via SSO have no password to prove anything with.

**Household-wide requirement.** Under **Settings → Household → Family**, an admin sees who has
already set it up and can make it mandatory. The requirement blocks *turning off* and puts a notice
on every account page without a second factor — it deliberately does not reject sessions that
already exist, because in a household where nobody has set it up yet that would lock everyone out,
including the admin.

**Single sign-on does not skip it.** If you have a second factor set up, Yuvomi asks for the code
after the OIDC provider sends you back — otherwise the household-wide requirement would only bind
those who sign in with a password.

Time matters: TOTP codes are derived from the clock, and Yuvomi accepts a deviation of ±30 seconds.
If codes are rejected on a device whose clock drifts, sync the clock rather than the app.

### SSO / OpenID Connect (Optional)

Enable single sign-on via any OpenID Connect provider (Authentik, Keycloak, Google, Microsoft Entra, etc.).

Pocket ID documents Yuvomi as one of its [client examples](https://pocket-id.org/docs/client-examples/yuvomi), which is a working set of values for the four variables below if you run that provider.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `OIDC_ISSUER` | OIDC provider issuer URL (e.g. `https://authentik.example.com/application/o/yuvomi/`) | - | No |
| `OIDC_PREVIOUS_ISSUER` | Only after the same provider moved to a new address (`OIDC_ISSUER` changed) and kept the identifiers of its users: the old address. Each linked account moves over at its next SSO sign-in, and the log at the start says how many are left; remove the variable afterwards. Do not set it for a different provider. | - | No |
| `OIDC_CLIENT_ID` | Client ID registered with your OIDC provider | - | No |
| `OIDC_CLIENT_SECRET` | Client secret for the registered application | - | No |
| `OIDC_REDIRECT_URI` | OAuth callback URL — must be registered with the provider (e.g. `https://yuvomi.example.com/api/v1/auth/oidc/callback`) | - | No |
| `OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM` | Set to `true` to allow account linking when the IdP omits the `email_verified` claim entirely. It does not cover a provider that sends `email_verified: false` - such an address is never linked, with or without this setting. Only enable for IdPs fully under your control that never issue unverified addresses. | - | No |
| `OIDC_TOKEN_AUTH_METHOD` | How Yuvomi authenticates at the provider's token endpoint: `client_secret_basic` (HTTP Basic header) or `client_secret_post` (request body). Unset picks automatically: `client_secret_basic`, unless the provider's discovery document offers `client_secret_post` only. Set it only when the sign-in fails with `invalid_client` although client ID and secret are right. Any other value fails the SSO start with a message naming the variable. | automatic | No |
| `OIDC_ALLOW_SIGNUP` | Set to `false` so an SSO sign-in never provisions a new account. Sign-in and account linking are unaffected, so the admin creates the account and the user signs in with SSO. Use this when your identity provider serves more people than this household. | `true` | No |
| `AUTH_ALLOW_PASSWORD_LOGIN` | Set to `false` to make SSO the only way in: the login form, password login and password reset are all switched off. Ignored until SSO is configured (all four OIDC variables, or `HOMEASSISTANT_URL` with `BASE_URL`) **and** at least one administrator account is linked to the provider, so a typo - or a fresh install - can never lock everyone out. | `true` | No |

When all four OIDC variables are set, a **"Sign in with SSO"** button appears on the login page. The flow uses Authorization Code + PKCE (S256) with a nonce. On first login, the user is matched by their OIDC `sub`. If no match exists, an existing local account is linked automatically **only when the provider reports a verified email (`email_verified: true`), exactly one account not yet linked holds that email address, and that address can only have been set by an admin** - that is, the account has no password ("SSO sign-in only", see below) or it is an admin account. Guests of shared expenses are never linked this way and do not count. Two things are refused instead of guessed, and neither creates an account:

- **The address is on more than one account.** The sign-in is refused with "Your email address belongs to more than one account here"; keep the address on one account only (Settings → Household → Family) and have the person sign in again.
- **The address belongs to a member account that has a password.** A member maintains their own address and could enter someone else's, so the first SSO sign-in of that other person would land in the member's account. The sign-in is refused with a message that points to the fix: the person signs in with their password and links SSO under **Settings → Account → Single sign-on**, or an admin switches the account to "SSO sign-in only" under **Settings → Household → Family**, after which the next SSO sign-in links it.

Unverified emails never take over an existing account; without a match a new account is provisioned (unless `OIDC_ALLOW_SIGNUP=false`). If your provider omits the `email_verified` claim, set `OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM=true` to enable linking. The setting covers a missing claim only: a provider that explicitly sends `email_verified: false` is taken at its word, and the address is not linked. authentik does this since 2025.10 - its default `email` scope mapping used to send `true` and now sends `false`. There the fix is on the provider side: create a custom `email` scope mapping that returns `email_verified` as `True` and select it in the provider instead of the default one. Only do that if every address in your authentik is one you entered or checked yourself. A member cannot set an email address on their own profile, their own contact or a shared-expense guest that already belongs to another account; an admin can, for example for a shared family mailbox, and SSO then treats that address as ambiguous.

**Who gets an account.** By default every identity your provider accepts gets one on first sign-in - convenient for a provider you run for this household alone, but a directory is a list of people, not a list of household members. Set `OIDC_ALLOW_SIGNUP=false` and provisioning stops: an unknown identity is turned away with "There is no account here yet for this SSO sign-in" instead of the generic SSO error, while known accounts sign in as before. Linking still happens too, which is what makes the switch usable: create the account under **Settings → Household → Family** with the member's email address and "SSO sign-in only" switched on, and their first SSO sign-in binds the two together (the provider must report `email_verified: true`, or the account owner links it themselves under **Settings → Account → Single sign-on**).

**Making SSO the only way in.** Even with SSO configured, Yuvomi keeps a second door open: the login form stays, password reset stays, and every account carries a password hash. Set `AUTH_ALLOW_PASSWORD_LOGIN=false` and that door closes - the login page shows nothing but the SSO button, `POST /auth/login` is refused outright (the rule sits on the route, not just on the page), and password reset disappears with it rather than staying as a route that can still send mail. **One exception is offered, and only where it applies (#962):** guests of shared expenses stay exempt from the switch, because they are external people with no entry in your identity provider, so a household that has such guests keeps a second button for them. A household that has none sees no second button - it used to appear regardless, which looked like a hole in the bolt you had just closed.

Three things are deliberate:

- **The switch only takes effect once somebody can actually get in through SSO.** Two conditions: all four OIDC variables set, and at least one administrator account already linked to the provider. Until then password login stays on and the server says so on startup. The second condition is what makes a fresh install work - it creates its first administrator through `/setup` with a password, and that account would otherwise be dead the moment it was created, with `/setup` closed behind it. Sign in once through SSO to link the admin account (an admin account links through its verified email address; otherwise use **Settings → Account → Single sign-on**), and the switch takes hold from then on. Members who still have a password link the same way before the switch takes hold, or an admin switches their accounts to "SSO sign-in only".
- **Invitations adapt.** While the switch is in effect, accepting an invitation creates an account with no password, linked on first SSO sign-in through the invitation's email address. An invitation without an email address is refused rather than consumed into an account nobody can reach.
- **Existing passwords are not touched.** Setting the variable back to `true` restores the form exactly as it was. Removing a password is a per-account decision instead: **Settings → Household → Family** offers "SSO sign-in only" both when creating a member and when editing one. An account switched this way carries a placeholder no password can ever match; switching it back requires setting a new password in the same step, so the account is never left with no way in at all.
- **Recovery is a documented `.env` change.** If the identity provider becomes unreachable, remove the line and restart. A break-glass admin account with a password would defeat the point of the switch, so there is none.

**Creating an account without a password.** Preparing an account for an SSO user used to mean inventing a password - and the invented password stayed a working credential. With OIDC configured, the "SSO sign-in only" toggle under **Settings → Household → Family** creates the account without one. Such an account needs an email address, and one that belongs to no other member: an account with no password and no linkable identity could never be signed into, because a matching *username* deliberately never links. This works whether or not `AUTH_ALLOW_PASSWORD_LOGIN` is set, so a household can run mixed: some members with a password, some SSO-only.

**Username of a newly provisioned account.** The name is taken from the first claim that yields something usable: `preferred_username`, then the non-standard `username` claim (Synology DSM SSO sends the plain account name there, where `sub` still carries the directory part), then `sub`. The email address is deliberately not a candidate: a household often shares one address across several members, so it identifies nobody, and its domain part only makes the name unwieldy. Whichever claim wins is reduced to the format every username in Yuvomi follows (`a-z A-Z 0-9 . _ -`, 3 to 64 characters), with accents transliterated and anything else turned into a hyphen. Admins can rename the account afterwards under **Settings → Household → Family**; sign-in keeps working either way, because the identity hangs on `sub`, not on the name.

**Linking an existing account yourself.** A matching *username* deliberately never links: anyone who names themselves `admin` at the identity provider would otherwise take over the local admin account. If neither the `sub` nor a verified email matches, the first SSO sign-in therefore creates a separate account - same name with a numeric suffix (`test1-1`), and the original account's data stays where it is. (A verified email that matches a member account with a password no longer does this: that sign-in is refused and names this card as the way in.) The way to merge the two is to sign in locally and open **Settings → Account → Single sign-on**, where "Link SSO account" runs the same provider flow and binds the resulting `sub` to the account you are signed in as. Being signed in is the point: the session names the local account and the provider names the remote one, which together prove ownership of both. Linking is refused when that `sub` already belongs to another account. The same card removes a link again - except on an account that was created through SSO, because it holds no password and the link is its only way in; set a password first.

### Sign in with Home Assistant (Optional)

Home Assistant speaks OAuth 2.0 but not OpenID Connect, so it cannot be set as `OIDC_ISSUER`. Set `HOMEASSISTANT_URL` instead and leave the four OIDC variables empty (if your `.env` started as a copy of an older `.env.example`, also remove its sample `OIDC_REDIRECT_URI`, which would otherwise win over `BASE_URL`): the SSO button then reads **"Sign in with Home Assistant"**, and everything in the SSO section above applies unchanged - linking under **Settings → Account → Single sign-on**, `OIDC_ALLOW_SIGNUP`, "SSO sign-in only" accounts and `AUTH_ALLOW_PASSWORD_LOGIN`. If a full OIDC provider is configured as well, it takes precedence.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `HOMEASSISTANT_URL` | The address the **browser** uses for Home Assistant (e.g. `https://ha.example.com`) | - | No |
| `HOMEASSISTANT_INTERNAL_URL` | Address for the server-side requests to Home Assistant, e.g. `http://homeassistant:8123` when both run on the same Docker network. Leave it empty if Home Assistant terminates TLS itself: then the public URL is used. | `HOMEASSISTANT_URL` | No |

No registration in Home Assistant is needed: Yuvomi identifies itself with its own address, so `BASE_URL` must be the address users open Yuvomi under (the callback is `BASE_URL` + `/api/v1/auth/oidc/callback`, or `OIDC_REDIRECT_URI` if set). Yuvomi only asks Home Assistant who signed in and revokes the token right away.

Home Assistant sends no email address, so the first sign-in cannot find an existing account by itself: an administrator binds a member to a Home Assistant user ID in the member dialog (**Settings → Household → Family**), also for an account without a password, or the member links it under **Settings → Account**. New accounts take the Home Assistant display name as username and always start as members: a Home Assistant administrator is not automatically a household administrator.

### Subscription Currency Conversion (Optional)

Budget → Subscriptions works fully without external services. Fixer can optionally provide live
exchange rates; this sends only currency codes to the configured provider.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `FIXER_API_KEY` | Fixer API key for live currency conversion. Rates are cached for 12 hours. | — | No |

Logo discovery fetches only public HTTPS sites, rejects private/link-local targets, does not execute
page scripts, and stores only a size-limited image. Service-name logo searches derive likely public
domains and inspect those sites directly; they do not scrape search-engine image results.

### Automated Backups (Optional)

Built-in cron-based database backup (default: 2 AM daily, keep last 7 copies). Status and manual trigger available in **Settings → Household → Backup and restore**.

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `BACKUP_ENABLED` | Enable scheduled backups (`true`/`false`) | `true` | No |
| `BACKUP_SCHEDULE` | Cron expression for backup schedule | `0 2 * * *` | No |
| `BACKUP_DIR` | Directory (inside container) where backup files are written. Must be a writable, mounted path, otherwise backups fail with `EACCES`. | `/backups` (container), `./backups` (bare metal) | No |
| `BACKUP_KEEP` | Number of most-recent backup files to retain | `7` | No |
| `BACKUP_UPLOAD_LIMIT` | Maximum size of a backup file uploaded for restore through the admin UI (Express body-limit syntax). Raise it when restoring a database larger than the default. | `100mb` | No |

**WebDAV backup target (optional):** After each local backup, Yuvomi can automatically upload the file to any WebDAV-compatible server (Nextcloud, ownCloud, Hetzner Storage Box, Infomaniak kDrive, etc.). Configure in **Settings → Household → Backup and restore → WebDAV Backup Target**, or via environment variables (env vars take precedence over the UI):

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `WEBDAV_BACKUP_ENABLED` | Enable WebDAV backup uploads (`true`/`false`) | — | No |
| `WEBDAV_BACKUP_URL` | WebDAV server URL (e.g. `https://cloud.example.com/remote.php/dav/files/user/`) | — | No |
| `WEBDAV_BACKUP_USERNAME` | WebDAV username | — | No |
| `WEBDAV_BACKUP_PASSWORD` | WebDAV password | — | No |
| `WEBDAV_BACKUP_PATH` | Remote directory path for backup files | `/yuvomi/backups/` | No |
| `WEBDAV_BACKUP_KEEP` | Number of remote backup files to keep | `7` | No |
| `WEBDAV_BACKUP_ALLOW_PRIVATE_NETWORK` | Allow a private/local network address for the server entered in Settings, such as a NAS; `false` allows public addresses only (`true`/`false`). An address in `WEBDAV_BACKUP_URL` is always allowed | `true` | No |

The upload follows a redirect only within the same server. If the server redirects to another
address, for example from `http://` to `https://`, the connection test reports the status (such as
301 or 308) and the backup is not sent there: enter the final address instead.

---

## HTTPS / Reverse Proxy (Nginx)

> **Optional for local access, required for network/internet access.** If you only access Yuvomi on the same machine (localhost), you can skip this section.

When exposing Yuvomi to your local network or the internet, you need HTTPS for security. Nginx acts as a reverse proxy that handles SSL termination and forwards requests to the Docker container.

### Install Nginx

On Debian/Ubuntu:

```bash
sudo apt install nginx
```

### Configure Nginx

Yuvomi ships with an example configuration. Copy it and replace `deine-domain.de` with
your actual domain — but do **not** enable the site yet: its HTTPS block references a
certificate that does not exist until the next step, and Nginx refuses to load an
`ssl` listener without one.

```bash
sudo cp nginx.conf.example /etc/nginx/sites-available/yuvomi
sudo nano /etc/nginx/sites-available/yuvomi   # replace deine-domain.de
```

The configuration includes:
- HTTP-to-HTTPS redirect
- Proxy pass to the Docker container on port 3000
- `client_max_body_size 140m`, so uploads up to Yuvomi's own limit get through: without it Nginx accepts only 1 MB and rejects larger documents with `413`. Files travel base64-encoded in the request body, which is about 1.4 times the file size, so a proxy limit below `MAX_UPLOAD_MB` x 1.4 cuts uploads short. Caddy and Traefik set no such limit by default.
- WebSocket upgrade headers (for connection upgrades)
- Security headers (HSTS, X-Frame-Options, etc.)

> **Using Nginx Proxy Manager instead?** You do not need this file: create a proxy host that
> points to port 3000, turn on **Websockets Support**, let NPM obtain the certificate, and put
> `client_max_body_size 140m;` into its **Advanced** tab. That tab is inserted into a server block NPM
> writes itself, so the whole file with its own `server` blocks does not belong there.

### Enable HTTPS with Let's Encrypt

Obtain the certificate **first**, then activate the site. The standalone method answers
the challenge on port 80 itself, so it works before any site is configured (the hooks
stop and restart Nginx around it, and are remembered for automatic renewals):

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot certonly --standalone -d <YOUR-DOMAIN> \
  --pre-hook "systemctl stop nginx" --post-hook "systemctl start nginx"
```

Now point the site at the new certificate and enable it: uncomment the two
`ssl_certificate` lines in `/etc/nginx/sites-available/yuvomi`, then link and reload:

```bash
sudo nano /etc/nginx/sites-available/yuvomi   # uncomment ssl_certificate + ssl_certificate_key
sudo ln -s /etc/nginx/sites-available/yuvomi /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

Verify auto-renewal is active:

```bash
sudo certbot renew --dry-run
```

### Update Yuvomi for HTTPS

`docker-compose.yml` reads `SESSION_SECURE` from your `.env` (`${SESSION_SECURE:-false}`), so you no longer need to edit the Compose file. When running behind an HTTPS reverse proxy, set these in `.env`:

```bash
SESSION_SECURE=true
TRUST_PROXY=1
```

> Both installers set these for you. The web installer's **Basic Configuration** step asks how Yuvomi is exposed (direct or behind a reverse proxy); the CLI installer derives them from the scheme of the base URL you enter — `https://` means proxy (`SESSION_SECURE=true`, `TRUST_PROXY=1`), anything else means direct access (`SESSION_SECURE=false`, `TRUST_PROXY=loopback`). On a re-run both keep a hand-tuned `TRUST_PROXY=2`: the CLI installer keeps any value already in your `.env`, and the web installer keeps it as long as you leave the exposure choice it pre-selects from your `.env` unchanged.

Then restart the container so the new values take effect:

```bash
docker compose up -d
```

### Alternative: Caddy

If you prefer Caddy, certificates are obtained and renewed automatically — the whole
reverse proxy is two lines in a `Caddyfile`:

```
yuvomi.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Set `SESSION_SECURE=true` and `TRUST_PROXY=1` in `.env` as above, then reload Caddy.

For a new installation where Caddy runs in Docker next to Yuvomi, [`deploy/caddy/`](../deploy/caddy/README.md)
has an example Compose deployment with automatic Let's Encrypt certificates. Like
`nginx.conf.example`, it is an example and not tested in CI.

---

## Connect AI Apps

An AI app such as Claude or ChatGPT can read and change entries in Yuvomi when you ask it to: "What is on this week?", "Put milk on the shopping list". There are two ways in, and both use the same address, `<BASE_URL>/mcp`:

| | Connection with consent (OAuth) | API token |
|---|---|---|
| Who sets it up | Each person for themselves, on a consent page of Yuvomi | An administrator, under **Settings → Household → API access** |
| Needs | A public `https://` address and the household switch | Only that the app reaches Yuvomi |
| The app reaches | At most tasks, shopping, the calendar with birthdays, and meals with recipes | The modules the token is limited to; a token without a limit reaches everything its account may do |
| Fits | Claude, ChatGPT and other apps that sign in through the browser | Programs on your own network, and apps that only take a fixed key |

Without a public address, use a token. For ChatGPT, use the connection: it [cannot send a key of your own](https://developers.openai.com/apps-sdk/build/auth). The rest of this section is about the connection; tokens are covered under [API token instead](#api-token-instead).

What an app reads goes to its provider. Read [section 2.9 of the privacy notes](PRIVACY-FOR-SELFHOSTERS.md#29-mcp-endpoint-ki-agent-zugriff) (in German) before you switch it on.

### Before You Start

1. **A public `https://` address.** claude.ai and ChatGPT call Yuvomi from their provider's servers, not from your device, so an address that only works at home is not enough. Claude Code runs on your own computer, but the sign-in still needs `https`.
2. **`BASE_URL` is exactly that address**, with `https://` and without a path: `https://planner.example.com` works, `https://example.com/yuvomi` and `http://` do not. Restart the container after a change.
3. **Your reverse proxy passes three paths on unchanged**, see [Reverse Proxy for AI Apps](#reverse-proxy-for-ai-apps).
4. **An administrator turns on Allow AI apps** under **Settings → Household → API access → AI apps**. It is off by default, and while it is off the sign-in addresses answer `404`. If `BASE_URL` does not fit, the reason stands there.
5. **An administrator allows each member** under **Settings → Household → Roles & permissions** with **Connect AI apps**. It is off for members at first; administrators may always connect. A child needs the permission on the child's own entry, the one of the role does not count. Guests, wall displays and accounts of the household help cannot connect an app.

Many providers set a minimum age of their own; it stands with each app below.

### Connect and Agree

The address to enter in the app is shown, with a copy button, under **Settings → Account → AI apps**. That page appears once AI apps work in your household. The address is your `BASE_URL` with `/mcp` at the end:

```text
https://planner.example.com/mcp
```

The app then opens Yuvomi in your browser. After you sign in, the consent page names the app, and you choose for each area whether it may read, or read and change. The app acts as you, but never as an administrator, and never reaches more than your own account does. It also sees entries of other people that you can see. You have 30 minutes to answer.

There is no tool that deletes something. The app can add and change entries, tick off tasks and shopping items, and empty fields. Clearing the due date of a task also removes the reminders of that task, including those of other members.

### Claude (Web, Desktop and Mobile)

> **Status:** Tried on 1 January 2027 against a public test instance. In the browser: connecting, asking for the calendar, a refused change while only reading was allowed, and adding a task once changing was allowed. On an iPhone: connecting and reading. Not tried: the desktop app, and renewing the access.

1. In Claude, open the [connectors](https://claude.ai/customize/connectors) and choose **Add → Add custom connector**. On a Team or Enterprise plan an owner adds it for the organization first.
2. Enter the address ending in `/mcp`. If you are asked how to sign in, keep OAuth and **Claude's OAuth client (CIMD)**.
3. Choose **Connect** and agree in Yuvomi.

Claude always connects from Anthropic's servers, also from the desktop app. It needs port 443 and [a public IPv4 address](https://claude.com/docs/connectors/building/troubleshooting#hostname-resolves-to-a-private-ip). Which plans can add connectors, and how many, is in [Anthropic's guide](https://claude.com/docs/connectors/custom/add-unlisted). Anthropic [requires an age of 18](https://www.anthropic.com/legal/consumer-terms).

Try: "What is on our calendar this week, and which tasks are due?" Claude lists both, and nothing changes in Yuvomi.

### Claude Code

> **Status:** Tried with Claude Code 2.1.358 on macOS against a local instance: signing in, renewing the access, switching off and on, signing out. A question to Claude that uses the tools, and a public instance, have not been tried yet.

Add the address:

```bash
claude mcp add --transport http yuvomi https://planner.example.com/mcp
```

Then sign in; the consent page opens in your browser:

```bash
claude mcp login yuvomi
```

`claude mcp list` then shows `yuvomi` as connected. The consent page says that the answer goes to this device, because Claude Code waits for it on your computer. Agree only if you started the sign-in yourself. To end it, run `claude mcp logout yuvomi`; that ends the connection in Yuvomi as well. More in [Anthropic's documentation](https://code.claude.com/docs/en/mcp).

Try: "Add milk and 500 g of flour to the shopping list." Two items appear in the first list, or in the one you name.

### ChatGPT

> **Status:** Tried on 1 January 2027 in the browser against a public test instance: connecting with CIMD and reading. Not tried: changing entries, and renewing the access.

1. Open ChatGPT in the browser and go to **Plugins**.
2. Choose the plus button, then **Add custom MCP server**.
3. Enter a name and the address ending in `/mcp`, and choose **OAuth**. For the client registration choose **CIMD**; Yuvomi does not offer dynamic registration (DCR).
4. Confirm the warning, create the plugin and agree in Yuvomi.

Which plans can do this, and who in a workspace may, is in [OpenAI's help article](https://help.openai.com/en/articles/12584461); the steps are in [its developer guide](https://developers.openai.com/api/docs/guides/developer-mode). OpenAI's terms for Europe [require an age of 13, or the higher one your country sets](https://openai.com/policies/eu-terms-of-use/).

Try: "Plan lasagne for dinner on Thursday and add a task to buy mozzarella by Wednesday." The meal appears in the meal plan and the task in the task list. By default ChatGPT asks before it changes something.

### Gemini

> **Status:** Not tried, and not known to work.

Google documents that Gemini [needs a registration address](https://developers.google.com/connected-apps/mcp/oauth) in the server's description for automatic registration. Yuvomi does not have one. The way left is a client ID and secret entered by hand:

1. An administrator registers the app under **Settings → Household → API access → AI apps**, with the redirect address that Google names for it. Yuvomi compares this address character by character, and the pages we read do not say which one a custom app of the Gemini app uses.
2. In Gemini, add a custom app with the address ending in `/mcp` and enter the client ID and the secret under the advanced settings.

Google's [help page](https://support.google.com/gemini/answer/17209137?hl=en&co=GENIE.Platform%3DDesktop) names the conditions, among them an age of 18, a personal Google account and being in the US.

### Other Apps

> **Status:** Tried on 1 January 2027 with Codex on macOS against a public test instance: it signs in by the address of its description, as in the first way below. An app registered by hand has only been tried with a test program.

An app fits if it speaks MCP over HTTP and signs in with OAuth and PKCE (S256). There are two ways it can identify itself:

- **By the address of a description of its own** (a Client ID Metadata Document). Nothing to set up: enter the address ending in `/mcp`.
- **With a client ID.** An administrator registers the app under **Settings → Household → API access → AI apps**: a name, its redirect addresses, and whether and how it sends a client secret. A redirect address is `https://`, or `http://` to the same computer (`localhost`). The secret is shown once.

An app that can only register itself (DCR) does not work with a connection. If it accepts a fixed key, use a token.

Try: "Move the dentist appointment to Friday at 3 pm." The app looks for the appointment and changes its time. For a series it has to say whether it means one date or all of them.

### API Token Instead

An administrator creates the token under **Settings → Household → API access**. Limit it to the modules the app needs: without a limit, the tools reach nearly the whole API with the rights of that account. The app sends it with every request:

```text
Authorization: Bearer <token>
```

For Claude Code on your own network, for example:

```bash
claude mcp add --transport http yuvomi http://192.168.1.20:3000/mcp --header "Authorization: Bearer <token>"
```

Over plain `http` everybody on the same network can read the token; prefer `https`. Claude on the web can [send a key as well](https://claude.com/docs/connectors/custom/add-unlisted#authenticate-with-request-headers), but still needs the public address. Neither the household switch nor **Connect AI apps** applies to tokens; an administrator revokes them on the same page.

### Reverse Proxy for AI Apps

Three paths have to reach Yuvomi as they are, with every header and without another sign-in:

| Path | For |
|---|---|
| `/mcp` | The calls of the app |
| `/oauth/` | The sign-in of the app |
| `/.well-known/` | How the app finds the sign-in |

A proxy that hands the whole host to Yuvomi already does this. That is how these are set up:

- **Nginx:** [`nginx.conf.example`](../nginx.conf.example) has one `location /` for everything and passes the `Authorization` header on. If you have a `location` of your own for `/.well-known/`, for example for certificates, narrow it to `/.well-known/acme-challenge/`.
- **Nginx Proxy Manager:** one proxy host for the whole address is enough. Its certificate rule only covers `/.well-known/acme-challenge/`. Do not put an **Access List** with user names on this host: it uses the same `Authorization` header as the app and removes it unless **Pass Auth to Upstream** is on. A custom location inherits the list, so it is no way around it.
- **Caddy:** the two lines [above](#alternative-caddy) and [`deploy/caddy/`](../deploy/caddy/README.md) pass everything on.
- **Traefik:** one router with a rule for the host only, without a path. Leave the `basicAuth` and `forwardAuth` middlewares off for the three paths, with a second router for them.

- **YunoHost:** keep the app open to visitors, as the package suggests; otherwise the portal takes the app's calls. YunoHost removes `Authorization: Basic`, so register an app by hand with the secret **In the request (client_secret_post)**, not in the header.
- **Home Assistant app:** it has no `https` of its own and needs a proxy in front like any other installation. Set its options **Public URL** and **Behind an HTTPS reverse proxy**.

Tried from the first look-up to a tool call, with a test program: `nginx.conf.example`, Caddy, and the nginx template of the YunoHost package with a rebuilt sign-in rule, not on a real YunoHost. For Nginx Proxy Manager and Traefik we only read their templates and documentation.

**What usually stops the app:**

- **A second sign-in in front** (Authelia, Authentik, Cloudflare Access, basic auth). The app cannot fill in that page. Take the three paths out of it, and nothing else.
- **A removed or changed `Authorization` header.** The app sends its token in it to `/mcp`, and some apps their client secret to `/oauth/token`.
- **Bot protection.** The calls come from servers, not from a browser, and may be taken for a bot. Cloudflare's Bot Fight Mode [cannot be skipped by a rule](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/) and has to be off for the domain. For a firewall, Anthropic publishes [its addresses](https://platform.claude.com/docs/en/api/ip-addresses).
- **A redirect** to another host name, such as from `example.com` to `www.example.com`. Enter the final address, and use it in `BASE_URL`.

In Authelia, [the first rule that fits wins](https://www.authelia.com/configuration/security/access-control/), so this one belongs above the rule for the same host:

```yaml
access_control:
  rules:
    - domain: planner.example.com
      policy: bypass
      resources:
        - '^/mcp([/?].*)?$'
        - '^/oauth([/?].*)?$'
        - '^/\.well-known([/?].*)?$'
```

For Cloudflare Access, add [a public path](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/) for each of the three.

**What still protects these paths:** anybody on the internet can then reach them without your first sign-in. `/mcp` answers only to a valid token or a signed-in session; every API token works there too, so one without a module limit is worth as much as the account behind it. `/oauth/` hands out access only after a signed-in person agreed on the consent page, which stays behind your extra sign-in. `/.well-known/` tells everybody that this is a Yuvomi with AI apps switched on, and nothing about the household. Yuvomi limits the requests per sender: 300 a minute for `/mcp`, 120 for the other two. For that, `TRUST_PROXY` has to be right; otherwise everybody shares one limit.

To check from outside your network, this has to answer `200` with your address in it:

```bash
curl -i https://planner.example.com/.well-known/oauth-protected-resource/mcp
```

And this has to answer `401` with a `WWW-Authenticate` header that names the address above:

```bash
curl -i -X POST https://planner.example.com/mcp -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
```

### Outgoing Proxy

Only for servers that reach the internet through a proxy (`NODE_USE_ENV_PROXY=1` with `HTTP_PROXY` or `HTTPS_PROXY`):

- Yuvomi calls itself when an app uses a tool. That call must not go to the proxy, so name the address it listens on in `NO_PROXY`. With `MCP_INTERNAL_BASE_URL`, name the host from there instead.

  ```bash
  NO_PROXY=127.0.0.1
  ```

- An app that describes itself is always looked up directly, never through the proxy, because the address comes from outside. If your server has no direct way out, that lookup fails. An administrator can register the app by hand instead, if it accepts a client ID.

`MCP_INTERNAL_BASE_URL` is rarely needed. For a connected AI app, Yuvomi never calls itself by way of `BASE_URL`, only at the address it listens on or at this one.

### Pause and End a Connection

| What you do | What happens |
|---|---|
| **Disconnect** under **Settings → Account → AI apps** | This connection ends at once. Administrators can end those of others too. |
| Turn off **Allow AI apps** | Every connection pauses with its next call. Turned on again, the same connections work again. Disconnecting works in between as well. |
| **Disconnect all AI apps** under **API access → AI apps** | Every connection ends. Apps registered by hand stay registered. |
| Take **Connect AI apps** away from a person | Their connections stop with the next call, but are not ended. If the permission comes back, the app may have to sign in again. |
| Revoke an app registered by hand | All connections of this app end. |
| Change or reset the password, turn on two-factor authentication, remove a passkey, unlink SSO, or "Sign out on other devices" | All connections of this person end. |
| Deactivate or remove the account | All connections of this person end and do not come back. |
| Restore a backup in the settings or with `scripts/restore-backup.js` | All connections end, and all apps registered by hand are revoked. |

**After a restore with the Docker Compose command** under [Restore](#restore), do this yourself: that command copies the file into place, so connections and registered apps are as open as they were in the backup. Use **Disconnect all AI apps** and revoke the registered apps you no longer want; the list of these apps only appears while **Allow AI apps** is on.

A connection also ends on its own: one year after you agreed, or after 90 days without use. What was ended does not come back; connect the app again. Removing Yuvomi in the AI app does not always end the connection in Yuvomi: in our test with Claude the old one stayed open, and connecting again added another entry. Disconnect the old one in Yuvomi.

Everybody in the household sees which person has connected which app, but not what it may do.

### If It Does Not Work

| What you see | Reason and remedy |
|---|---|
| The app says it cannot reach the server or finds no sign-in | Run the two checks [above](#reverse-proxy-for-ai-apps). `404` on the first one: the switch is off or `BASE_URL` does not fit; an administrator finds the reason under **Settings → Household → API access → AI apps**. A sign-in page, a `403` or a redirect: something in front of Yuvomi. |
| "Your account may not connect AI apps" | An administrator has to allow **Connect AI apps** for this person, for a child on the child's own entry. |
| "Nothing you can share" | The account has no access to any of the areas the app asks for. |
| "This request no longer exists" | It is older than 30 minutes, was answered already, or was started in another browser. Start again in the app. |
| "The app cannot be reached" | Yuvomi could not load the app's description from its provider. Wait half a minute and start again. If it stays like that, check whether your server gets out to the internet directly. |
| "This app is not registered here" | The client ID is wrong, or the app was revoked, for example by a restore. Register it again. |
| "The app's request is faulty" | For an app registered by hand, compare the redirect address first. |
| It worked, and now the app asks to sign in again | The connection ended or is paused, see the table above. |
| The app is connected, but a tool fails with "Could not reach the Yuvomi API from the server itself" | Yuvomi cannot call itself. Look at [Outgoing Proxy](#outgoing-proxy); the server log has a line `Loopback to the own API failed` with the address it tried. |
| The app gets `429` | More than 120 calls a minute in one connection. Wait a minute. |
| Claude Code stops after you agreed: "Existing OAuth client information is required when exchanging an authorization code" | Claude Code could not write to its store for sign-in data, on macOS because no keychain was available. This is not a fault in Yuvomi. Make the keychain available and sign in again. |

The server log names only the kind of an error in the sign-in, never an address or a token.

---

## Podman & systemd Autostart (rootless)

On RHEL-based systems you can run Yuvomi as a rootless systemd service via Podman
[Quadlet](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html). Yuvomi
ships a ready-made unit at `tools/quadlet/oikos.container`.

```bash
# 1. Create the data folders and drop your generated .env in place
mkdir -p ~/.local/share/oikos/{data,backups,modules,documents} ~/.config/oikos
cp /path/to/oikos/.env ~/.config/oikos/.env

# 2. Install the Quadlet unit
mkdir -p ~/.config/containers/systemd
cp tools/quadlet/oikos.container ~/.config/containers/systemd/

# 3. Generate and start the service
systemctl --user daemon-reload
systemctl --user start oikos

# 4. Keep it running across reboots (even without an active login session)
loginctl enable-linger "$USER"
```

The unit publishes port 3000, applies the SELinux `:Z` relabel to its volumes, runs the
same healthcheck as Compose, and restarts automatically. Edit the `PublishPort` /
`Volume` paths in the file to taste; for a system-wide (rootful) service, place the unit
in `/etc/containers/systemd/` and use `systemctl` without `--user`.

---

## Updates

> **One-time step when upgrading past the container rename (Oikos → Yuvomi):** the Docker/Podman
> service and container were renamed from `oikos` to `yuvomi`. Your data is safe - the database
> volume is unchanged and the app migrates an existing `oikos.db` to `yuvomi.db` automatically on
> first start. But the old `oikos` container lingers as an orphan and keeps holding host port 3000,
> which prevents the new `yuvomi` container from starting. Run the update once with
> `--remove-orphans`:
>
> ```bash
> docker compose up -d --remove-orphans
> # Podman: podman compose -f podman-compose.yml up -d --remove-orphans
> ```
>
> TrueNAS, Unraid and Podman-Quadlet installs keep the legacy `oikos` slug and are unaffected.

### Option B — Pre-built Image

Pull the latest published image and restart:

```bash
docker compose pull
docker compose up -d
```

No rebuild needed. The database volume persists across updates.

### Option C — Build from Source

```bash
cd yuvomi
git pull
docker compose up -d --build
```

### When to Stop First

If the [CHANGELOG](../CHANGELOG.md) mentions database migrations or breaking changes, stop the container before updating:

```bash
# Option B (pre-built)
docker compose pull
docker compose down
docker compose up -d

# Option C (build from source)
docker compose down
git pull
docker compose up -d --build
```

> **Recommendation**: Read the CHANGELOG before every update. Back up your database beforehand (see next section).

### Going back

Migrations only run forward. The list is append-only and a CI test keeps it that way, so any
backup from an older Yuvomi restores into any newer one, and a database that a newer version has
opened carries migrations an older version does not know. The way back after a bad update is
therefore the backup you took before it, or the `.pre-restore-*` copy a restore leaves next to the
database, never an older image on the current database: an older version refuses to start on a
database a newer one has opened, because what it writes in the meantime can be lost on the next
update, and a backup written by a newer version is refused with a message to update first.
`DB_ALLOW_NEWER_SCHEMA=1` starts it anyway, at your own risk, and says so on every start.

---

## Backup & Restore

### Where is the Data?

The SQLite database lives in the host folder configured through `DATA_DIR` and is mounted at `/data` inside the container. The database file is `/data/yuvomi.db`.

Next to it, Yuvomi keeps `yuvomi.db.lock` while it runs (see [Restore](#restore)); leave it in place.

Scheduled backups are written to the host folder configured through `BACKUP_DIR` and mounted at `/backups` inside the container.

> **WebDAV documents are outside the database.** A SQLite/database backup contains their metadata
> and storage keys, but not their binary files. If WebDAV document storage is enabled, back up the
> configured WebDAV target separately. A complete restore requires both matching backups.

### Backup

Use the built-in backup helper to create a consistent SQLite backup from the running container, then copy it to your host:

```bash
docker compose exec yuvomi node --import ./server/utils/load-secrets-readonly.js -e "import('./server/db.js').then(async db => { await db.backupToFile('/data/yuvomi-backup.db'); process.exit(0); })"
docker cp yuvomi:/data/yuvomi-backup.db ./yuvomi-backup-$(date +%Y%m%d).db
```

Admins can also download a backup from **Settings → Household → Backup and restore**.

If you want to store the database and backups in specific local folders, set these in `.env` before starting Compose:

```bash
DATA_DIR=./data
BACKUP_DIR=./backups
```

### Restore

Admins can restore a backup from **Settings → Household → Backup and restore**. For operational restores via Docker Compose, stop the running app, mount the backup into a temporary container that uses the same Docker volume, and replace the database file:

```bash
SERVICE=yuvomi
BACKUP="$PWD/yuvomi-backup-20260401.db"
docker compose stop "$SERVICE"
docker compose run --rm -v "$BACKUP:/tmp/yuvomi-restore.db:ro" --entrypoint sh "$SERVICE" -c 'set -eu; node server/check-backup.js /tmp/yuvomi-restore.db; target="${DB_PATH:-/data/yuvomi.db}"; case "$target" in */oikos.db) target="${target%/oikos.db}/yuvomi.db";; esac; stamp=$(date -u +%Y%m%dT%H%M%SZ); if [ -f "$target" ]; then cp "$target" "$target.pre-restore-$stamp.0.partial"; sync; mv "$target.pre-restore-$stamp.0.partial" "$target.pre-restore-$stamp"; fi; staging="$target.restore-tmp-0-$stamp"; cp /tmp/yuvomi-restore.db "$staging"; chmod 600 "$staging" 2>/dev/null || true; chown node:node "$staging" 2>/dev/null || true; sync; if [ -f "$target-wal" ]; then if [ -s "$target" ]; then mv "$target-wal" "$target.pre-restore-$stamp-wal"; else mv "$target-wal" "$target.pre-restore-$stamp.wal-kept"; fi; fi; rm -f "$target-shm"; sync; mv "$staging" "$target"; sync'
docker compose up -d "$SERVICE"
```

If your Compose service is renamed, set `SERVICE` to that name, for example `SERVICE=familyplanner`.

The command first checks the backup the same way a restore from the settings page does (it has to open with this installation's `DB_ENCRYPTION_KEY`, every page is checked, and a backup from a newer Yuvomi is refused) and stops before changing anything if the check fails. If you are switching `DB_ENCRYPTION_KEY` to the key of the installation that wrote the backup, change it in `.env` before running the command, so the check opens the backup with it. The command then copies the backup next to the database and only then moves it over the database file in one step; Yuvomi removes a leftover copy on its next start. `docker compose stop` does not fold the write-ahead log into the database file, so the last changes may still be in `yuvomi.db-wal`: the command moves that file next to the pre-restore copy (as `yuvomi.db.pre-restore-<stamp>-wal`, where SQLite picks it up when the copy is opened) instead of deleting it. If the database file itself is empty (0 bytes, see the start-up message about an empty database file), the log goes to `yuvomi.db.pre-restore-<stamp>.wal-kept` instead: SQLite discards a `-wal` next to an empty file the first time that file is opened, even just for reading. An interrupted restore leaves the old database in place; only if it stops between moving the log and moving the backup in are the last changes found with the pre-restore copy instead. The restored file gets mode `0600` and the owner `node`, whatever mode the backup file had (a backup on read-only media is often `0444`, and a database with that mode could not be written). On a data volume that does not allow changing modes (some SMB or FUSE mounts on a NAS), that step is skipped and the permissions of the mount apply; the command runs as root in the container, so it cannot tell from there whether the file is writable for Yuvomi. `DB_PATH` must be a regular file, not a symlink: the restore replaces the file at that path, so a symlink there would be replaced by the restored file instead of being followed.

This command also leaves connected AI apps as they were in the backup, while a restore from the settings page or with the helper below ends them. If your household uses them, see [Pause and End a Connection](#pause-and-end-a-connection).

For a local CLI restore outside Docker, stop Yuvomi first, set the same environment variables used by the app and run it as the user Yuvomi runs as (or as root; the restored file must stay writable for the user or group that could write the current database, and the restore stops before replacing anything if it cannot make it so):

```bash
DB_PATH=/path/to/yuvomi.db node --import dotenv/config scripts/restore-backup.js ./yuvomi-backup-20260401.db
```

The restore helper validates that the file is a Yuvomi database and undamaged (every page is checked), and refuses one written by a newer Yuvomi than the one running (update first, then restore), before replacing the active database. The replacement is written next to the database file and swapped in with a single rename, so an interrupted restore leaves the old database in place. It also keeps a pre-restore copy next to the database file for emergency rollback. Yuvomi has to be stopped for a CLI restore: the restore refuses to run while a Yuvomi server uses the database (`Restore refused: A Yuvomi server is using ...`), and a server that starts while a CLI restore runs waits until it has finished, with a log line every 30 seconds. Both hold a lock on `yuvomi.db.lock` next to the database file. The operating system holds that lock and drops it when the process ends, also after a crash, so there is nothing to clean up.

- **Never delete `yuvomi.db.lock`** while Yuvomi runs: a new file would carry a new lock, and a CLI restore would no longer see the running server. Deleting it while Yuvomi is stopped is harmless; it is recreated on the next start. It is a few kilobytes and can go into backups of the data folder.
- The lock works between processes that share one kernel: a server and a CLI restore on the same host, in the same container or in two containers on the same volume. It does not reach across machines, and not from macOS or Windows into a container of Docker Desktop through a bind mount - a CLI restore on the host does not see a server in the container there. On NFS mounted with `nolock` and SMB mounted with `nobrl`, locks only apply on the host that took them. SQLite depends on the same locks for the database itself, which is why the database should not be shared between machines at all.
- If the file system cannot take the lock at all (the file cannot be created or written, or locks are not supported), Yuvomi and the CLI restore log `Could not lock ...` and carry on without it, as before this lock existed. Then nothing stops a CLI restore next to a running server.

### Moving to a new server (backup from another installation)

A backup carries the encryption of the installation that wrote it, so a new installation with a `DB_ENCRYPTION_KEY` of its own cannot open it as it is. Do not swap the new installation's key for the old one: its own database is encrypted with the key it has, and after the swap Yuvomi no longer starts.

Instead, restore with the old installation's key as the **backup key**:

- **Settings → Household → Backup and restore:** upload the file. When it does not open with this installation's key, the dialog asks for the backup key - enter the old installation's `DB_ENCRYPTION_KEY` and restore again.
- **API:** send the key as base64 of its UTF-8 bytes in the `X-Backup-Key` header of `POST /api/v1/backup/restore`. It is never read from the URL. The request needs a signed-in browser session with its CSRF token; an API token gets 403 with reason `browser_session_required`. For a script, use the CLI.
- **CLI:** pass the key on stdin, never as an argument (it would show up in the process list):

  ```bash
  IFS= read -rs OLDKEY; printf %s "$OLDKEY" | DB_PATH=/path/to/yuvomi.db node --import dotenv/config scripts/restore-backup.js ./yuvomi-backup.db --backup-key-stdin; unset OLDKEY
  ```

The backup is decrypted with the backup key and re-encrypted with this installation's own key before it replaces the database; the backup key is used only for that restore and is not stored. A wrong backup key leaves the installation unchanged. The installation's own `DB_ENCRYPTION_KEY` stays as it is - after the restore, and after every restart, it is the one that opens the database.

Two limits:

- An installation **without** a `DB_ENCRYPTION_KEY` refuses a backup key rather than storing the backup decrypted. Set a key first (`openssl rand -hex 32`), restart Yuvomi - its current database is encrypted with it on that start - then restore with the backup key.
- Over plain HTTP the backup key crosses the network unencrypted, and the dialog says so. Use HTTPS, or restore from a machine on the same local network.

### Automated Backups

Yuvomi already writes a daily backup at 2 AM and keeps the last seven (see the `BACKUP_*` variables). Add a cron job only if you want an extra copy elsewhere on the host (adjust the paths to your preference):

```bash
crontab -e
```

Add this line:

```
0 3 * * * cd /path/to/yuvomi && docker compose exec -T yuvomi node --import ./server/utils/load-secrets-readonly.js -e "import('./server/db.js').then(async db => { await db.backupToFile('/data/yuvomi-cron-backup.db'); process.exit(0); })" && docker cp yuvomi:/data/yuvomi-cron-backup.db /path/to/backups/yuvomi-$(date +\%Y\%m\%d).db
```

This creates a backup at 3:00 AM every day.

---

## Troubleshooting

<details>
<summary>Container stops at startup: "SESSION_SECRET is still the placeholder"</summary>

Your `.env` still carries `SESSION_SECRET=REPLACE_WITH_A_LONG_RANDOM_STRING` from `.env.example`.
That value is printed in this repository, so anyone who can reach your instance could forge a
session cookie and sign in as any user - which is why the server refuses to start with it rather
than running on in that state.

Generate a real one and put it in `.env`:

```bash
openssl rand -base64 48
```

Then restart the container. Everyone will have to sign in again once; nothing else is lost, and no
data is affected.

</details>

<details>
<summary>Uploads fail with "Request body too large"</summary>

A single upload may be as large as `MAX_UPLOAD_MB` (default 5). Raise it in `.env`, for example
`MAX_UPLOAD_MB=25`, and restart the container - the hints in the interface follow the new value.

Keep in mind what the limit protects: the request body is buffered in memory before any route sees
it, and a file travels as base64, which adds a third to its size. On a small machine a very large
value can end the container mid-upload, so raise it to what your documents need rather than to the
highest number the app accepts (100).

</details>

<details>
<summary>Port already in use</summary>

If port 3000 is already occupied by another application:

```bash
lsof -i :3000
```

Either stop the conflicting process, or change the host port in your `.env` file — `docker-compose.yml` maps `OIKOS_HTTP_PORT` to the container's port 3000 automatically:

```bash
OIKOS_HTTP_PORT=8080
```

Then run `docker compose up -d` to apply it.

</details>

<details>
<summary>Permission denied (Docker)</summary>

If Docker commands fail with "permission denied":

```bash
sudo usermod -aG docker $USER
```

Log out and back in (or reboot) for the group change to take effect.

</details>

<details>
<summary>Backup fails with <code>EACCES: permission denied, mkdir './backups'</code></summary>

The relative path in the message is the giveaway: the app fell back to its bare-metal
default (`./backups`, i.e. `/app/backups` in the container) instead of writing to the
mounted `/backups` volume, and the unprivileged `node` user cannot create it there.
Your host folder is fine — it just was never the target.

This happened on deployments that mounted `/backups` without also setting `BACKUP_DIR`
(Unraid before this fix, hand-rolled `docker run`). Update to the current image, which
defaults `BACKUP_DIR` to `/backups`. If you build or run the container yourself, pass it
explicitly:

```bash
docker run -e BACKUP_DIR=/backups -v /path/on/host/backups:/backups ...
```

Since this fix the error message names the resolved absolute path, so a genuinely
unwritable mount is easy to tell apart from a misconfigured `BACKUP_DIR`.

</details>

<details>
<summary>Permission denied on volumes (Podman / SELinux)</summary>

If the container logs show `EACCES` / permission errors writing to `/data` or `/backups`
on an SELinux system, you started it without the `:Z` relabel. Use `podman-compose.yml`
(which carries `:Z` on every bind mount) instead of `docker-compose.yml`:

```bash
podman compose -f podman-compose.yml up -d
```

To relabel existing host folders manually:

```bash
chcon -Rt container_file_t ./data ./backups ./modules ./documents
```

</details>

<details>
<summary>Weather, calendar subscriptions and other outside services stop working (rootless Podman)</summary>

The app itself works, but everything that reaches out to the internet fails: the weather tile says
"Weather currently unavailable", ICS subscriptions and CalDAV to outside servers stop updating. The
log shows `fetch failed`:

```bash
podman logs oikos 2>&1 | grep '"level":"warn"' | tail
```

In production the log lines are JSON, so search for `"mod":"Weather"` rather than `[Weather]`.
Test from inside the container:

```bash
podman exec oikos node -e "fetch('https://api.open-meteo.com').then(r=>console.log(r.status)).catch(e=>console.log('ERR',e.cause?.code))"
```

Any HTTP status (400 is fine here) means the container can reach the internet. `ERR ENETUNREACH`
means it has no route out, even when name lookups still work. Check the container's routing
table:

```bash
podman exec oikos cat /proc/net/route
```

If it shows only the header line, the rootless default network (`pasta`) left the container without
any route. Restarting does not always help. Switch the unit to the rootless bridge network by adding
this line under `[Container]` in `~/.config/containers/systemd/oikos.container`:

```ini
Network=podman
```

Then reload and restart:

```bash
systemctl --user daemon-reload
systemctl --user restart oikos
```

On the bridge network Yuvomi sees the bridge gateway instead of each client's address. Behind a
reverse proxy that sets `X-Forwarded-For` this makes no difference; without one, sign-in lockout
and rate limits count all clients as one.

</details>

<details>
<summary>Container starts but page is not reachable</summary>

1. Check the container status:
   ```bash
   docker compose ps
   ```
   The state should show "Up" and "healthy".

2. Check the logs for errors:
   ```bash
   docker compose logs
   ```

3. Verify the port mapping:
   ```bash
   docker port yuvomi
   ```

4. Check your firewall rules if accessing from another device.

</details>

<details>
<summary>Database encryption error</summary>

If the logs show SQLCipher errors, the `DB_ENCRYPTION_KEY` in your `.env` file (or, for a key Yuvomi generated itself, the file `.secrets/DB_ENCRYPTION_KEY` next to the database) is either missing or does not match the key used when the database was created.

If this is a fresh install, remove the database folder and start over. The compose file
uses bind mounts, so `docker compose down -v` does **not** delete anything here — the
encrypted database survives it and the error persists. Remove the host folder itself:

```bash
docker compose down
rm -rf ./data   # your DATA_DIR, if you changed it — this permanently deletes the database
docker compose up -d
```

If you have existing data, you need the original encryption key. There is no way to recover data without it.

</details>

<details>
<summary>Native module build fails during Docker build</summary>

> **Tip**: If you hit build issues, switch to the pre-built image (Option B above) — it ships the database module ready to run and requires no local build step.

The database encryption is built into the `better-sqlite3-multiple-ciphers` module, so no system SQLCipher is needed. Its npm package already contains the binaries for Linux on x64 and arm64, so normally nothing is compiled. Only on a platform without a bundled binary does `node-gyp` build the module from source; the Dockerfile installs `python3`, `make` and `g++` in the build stage for that case.

So if the build fails, check both: your Docker installation is up to date, and the build has internet access to reach the Debian package mirrors and the npm registry.

On resource-constrained systems, the source fallback may run out of memory. Ensure at least 1 GB of RAM is available during the build.

</details>

<details>
<summary>Nginx 502 Bad Gateway</summary>

This means Nginx cannot reach the Docker container. Check:

1. Is the container running?
   ```bash
   docker compose ps
   ```

2. Is the `proxy_pass` port in your Nginx config correct? It should match the host port in `docker-compose.yml` (default: `3000`).

3. Is the container listening on the expected port?
   ```bash
   docker compose logs | grep "Server running"
   ```

</details>

<details>
<summary>"Something went wrong" right after updating, mentioning a module export</summary>

A tab that was left open while the container was updated can end up mixing versions: the
browser keeps one module map per page, so a freshly loaded part of the new version binds
against parts of the old one that are still in memory. The error names the mismatch, for
example `The requested module '/utils/empty-state.js' does not provide an export named
'mountLoadError'`.

Reloading the page clears it - the state cannot survive a reload:

- Desktop: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> (<kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>R</kbd> on macOS)
- Installed PWA: close and reopen the app

Since v1.64.1 the app prevents this by itself: once it learns that a new version is
available, it stops loading further parts of the old page and reloads instead. Updating
**to** that version can still show the error once, because the safeguard only ships with
the version it protects. It does not indicate a damaged database - unrelated errors in
the container log, such as SQLite messages, are worth checking separately.

</details>

<details>
<summary>CalDAV tasks are not syncing</summary>

Adding a CalDAV account only sets up **calendars**. Task lists live in their own section under
**Settings → Modules → Tasks → Reminder sync** ("For the household"), and each list has to be
switched on there and mapped to Tasks or Shopping before anything is mirrored. That step is
deliberate: enabling every list by default would pull a server's existing reminders into your task
board unannounced.

After switching a list on, either press "Sync reminders" or wait for the next scheduled run
(`SYNC_INTERVAL_MINUTES`).

Once a list is enabled for **Tasks**, it also becomes a destination: the task dialog gains a "sync
target" field, and a task created in Yuvomi with a target set is uploaded on the next run (or right
away, on save). Each member sets their own default under **Settings → Modules → Tasks → Default
reminder list** ("For me") - which lists the household mirrors is an admin decision, which of
them your new tasks go to is yours. A task without a target stays local, as every task did before.
Lists mapped to **Shopping** are not offered as task destinations: a task sent there would come back
as a shopping item. Subtasks are never uploaded on their own, and a task that has already been
uploaded cannot be moved to a different list.

One boundary worth knowing if you use both mirroring and the task lock: a **locked** task is closed
to everyone but its creator and admins inside Yuvomi, but an **inbound sync still rewrites its
mirrored fields**. The sync runs with the household's CalDAV credentials rather than as a member,
and whoever holds those has full access to the list anyway; the alternative would be to let the
mirror diverge silently, which is worse. Keep tasks you want locked on a list nobody else can write
to, or leave them local.

If the page shows no lists at all, the server is not advertising any collection that accepts
`VTODO`. Create a task list in your CalDAV server (in Radicale, Nextcloud or your client of
choice), then press "Refresh reminder lists".

Before v1.75.7 the page only looked for lists when that refresh button was pressed, so a freshly
added account showed an empty state even when the server was serving task lists. Upgrading fixes
this without any action on your part. A second bug, fixed in v1.68.1, made the fetch ask for
appointments on task lists, which left the mirror empty against Radicale and Nextcloud.

**iCloud is the exception: Apple Reminders is no longer a CalDAV source.** With iOS 13 and
macOS 10.15 the upgraded Reminders app moved its lists into a private store that no CalDAV client
can read. Over CalDAV, iCloud still serves the task collections that existed *before* that switch -
usually none, sometimes a single orphaned list that the Reminders app itself no longer shows. So an
iCloud account whose calendars sync perfectly can still offer no usable reminder list, and no
setting on either side changes that. The reminders page states this on every iCloud
account. If you want your Apple tasks in Yuvomi, keep them in a CalDAV-backed list (Nextcloud,
Radicale, Baikal) and subscribe to it from the Reminders app's "Other" account rather than iCloud.

</details>

<details>
<summary>Outlook events are not appearing</summary>

Work through this in order — each step rules out one of the four things that stop a push.

**1. Is the provider configured at all?** All three of `MS_CLIENT_ID`, `MS_CLIENT_SECRET` and
`MS_REDIRECT_URI` must be set; with one missing, the Outlook panel stays inactive and nothing is
ever sent. `MS_REDIRECT_URI` has to match the redirect URI in the Entra app registration
character for character, including the scheme and any trailing path.

**2. Is a target calendar picked?** Connecting an account enables nothing on its own — newly
discovered calendars start switched **off** by design, so that the first push cannot land in a
personal main calendar unannounced. Pick an auto-sync target calendar **and** the family member
the account belongs to; without both, the automatic push does not run at all. A calendar that
Microsoft reports as read-only is skipped even when enabled.

**3. Which events are eligible?** Only local events are pushed. Appointments that came in from
Google, CalDAV, iCloud or an ICS subscription are excluded on purpose — they usually already
exist in Outlook natively, and pushing them would duplicate them. The auto-sync also honours
per-event visibility: an event the chosen family member is not allowed to see is not pushed to
their calendar.

**4. Has the sign-in expired?** Refresh tokens for personal Microsoft accounts expire after about
90 days of inactivity, and the client secret of the app registration expires after at most 24
months. In the first case the account shows a "reconnect" button; in the second, every account
stops working at once and a new secret has to be created in Entra and written to
`MS_CLIENT_SECRET`.

A push is not immediate: it happens on the shared sync run (`SYNC_INTERVAL_MINUTES`, 15 minutes by
default), right after connecting, and whenever an admin triggers it manually. The same applies in
reverse — deleting an event in Yuvomi removes it from Outlook on the *next* run, not instantly.

Editing a pushed event in Outlook is pointless: Yuvomi is the source of truth and resets it to its
own state on the next run, and re-creates it if you delete it there. To get rid of an event for
good, delete it in Yuvomi. Note also that disconnecting an account leaves everything already
pushed behind in Outlook — clear those events in Yuvomi *before* disconnecting, or delete them by
hand in Outlook afterwards.

</details>

<details>
<summary>Single CalDAV events never show up, and nothing is logged</summary>

Fixed in v2.47.0 (#883). Update and run a sync; the missing events arrive on the next pass.

Before that, Yuvomi discarded any calendar object whose URL did not contain `.ics`. That extension
is pure convention - RFC 4791 prescribes no name for the object resource, and a server is free to
assign its own. Stalwart, for instance, does so for everything created over JMAP (`NZtPkIOMoK`),
while objects written by a CalDAV `PUT` keep the client-chosen `<uid>.ics`. In the same calendar,
part of the events synced and part did not - and because the discarded ones were never fetched, no
log line could name them: the sync reported success with a plausible event count.

If events are still missing after the update, the server log now names them. Anything the parser
rejects is reported at warn level with its UID and the reason, so a report can point at a concrete
event instead of an absence.

</details>

---

## Uninstall

Stop and remove the container:

```bash
docker compose down
```

The compose file uses bind mounts, so `docker compose down -v` does **not** delete your
data — the folders stay on the host. To remove all data, delete them yourself:

```bash
rm -rf ./data ./backups ./modules ./documents
```

If you cloned the repository (Options A/C), those folders live inside it, so removing the
repository removes everything at once. If you installed with only the downloaded compose
file (Option B), the folders sit next to that file — the `rm` above is the step that
actually deletes your data:

```bash
cd .. && rm -rf yuvomi
```

> **Warning**: Deleting these folders permanently removes all data including the database.
> Create a backup first if needed. Only the Portainer stack uses named volumes; there
> `docker compose down -v` (or deleting the stack incl. volumes) removes the data.
