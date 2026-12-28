# Yuvomi documentation

Start here if you are looking for something and do not know which file holds it. The
[README](../README.md) introduces the product; this page lists what lies behind it. Most
documents are in English; where one is in German, the entry says so.

## Run Yuvomi

| Document | What you find there |
|---|---|
| [Installation](installation.md) | Every way to install, HTTPS, backups, updates, troubleshooting |
| [Passkeys](passkeys.md) | Sign in with a fingerprint, a face or a security key |
| [Notification webhooks](notification-webhooks.md) | Send reminders to your own HTTP endpoint |
| [Immich screensaver](immich-screensaver.md) | Show photos from Immich on an idle display |
| [Wall page example](wall-page-example.md) | Show today on a tablet that is too old for Yuvomi, through the API |
| [Privacy for self-hosters](PRIVACY-FOR-SELFHOSTERS.md) | What to consider under the GDPR (German) |
| [Security policy](../SECURITY.md) | Report a vulnerability, see what the app protects and how |
| [Support](../SUPPORT.md) | Where to ask |

## Understand the project

| Document | What you find there |
|---|---|
| [Specification](SPEC.md) | Data model and behaviour of every module. Long: search it, do not read it through |
| [Decisions](DECISIONS.md) | Questions that were argued out once, with the rule and the reason |
| [Scope](SCOPE.md) | What Yuvomi will not become, and why |
| [Roadmap](ROADMAP.md) | Direction without dates |
| [Changelog](../CHANGELOG.md) | What changed in which release |

## Work on the code

| Document | What you find there |
|---|---|
| [Contributing](../CONTRIBUTING.md) | Setup, hard constraints, [where things live](../CONTRIBUTING.md#project-structure), conventions, pull requests |
| [Test suites](test-suites.md) | Which suite holds which rule. Long: search for the suite (German) |
| [Frontend templates](frontend-templates.md) | Drawing with lit-html |
| [Page composition](PAGE-COMPOSITION.md) | How a page is laid out |
| [Design system](../DESIGN.md) | Colours, type, components and the reasons behind them (German) |
| [Third-party modules](../MODULES.md) | Build your own module |
| [Releasing](RELEASING.md) | From merged to published, also for a fork |
| [Architecture hubs](architecture-hubs.md) | A dated analysis of the most used helpers (German) |

## What else is in this folder

`docs/` is also the source of the website [yuvomi.cloud](https://yuvomi.cloud): GitHub Pages
serves this folder as it is. The HTML pages, the logo and icon files, `assets/`, `fonts/`,
`screenshots/`, `CNAME`,
`robots.txt`, `sitemap.xml` and the two verification `.txt` files belong to it, so a file that
is moved here changes a public address.
