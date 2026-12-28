# A small wall page for old tablets

Yuvomi itself, the wall tablet mode included, needs Safari 15.4 or a browser of the same age.
A tablet that stopped at iOS 12 cannot open it. What does work is a small page of your own: a
program next to Yuvomi reads the overview through the API and hands the tablet plain HTML.

This page shows one such program. It is an example to start from, not a part of Yuvomi, and it
is not updated with it.

## What it shows and what it does not do

- Today's events, today's and overdue tasks of each person, and the weather if it is set up.
- It only reads. It cannot tick off a task, and it is not a paired wall tablet: it does not
  appear under **Wall tablets** in the settings.
- It shows only what everyone in the household may see. The program asks for
  `audience=household`, the answer Yuvomi draws its own wall from. Without that parameter a
  token sees everything its account sees, private entries included.
- Tasks that nobody is assigned to are missing, as on Yuvomi's own wall.

**The page has no sign-in.** Everybody who can reach its address can read it. Keep it in your
home network and do not publish it.

## 1. Create a token that can only read

1. Sign in as an administrator and open **Settings → Household → API access**.
2. Enter a name, for example "Kitchen wall", and choose under **Acts as** an account without
   private entries.
3. Turn on **Limit to selected modules** and set **Overview**, **Calendar**, **Tasks** and
   **Weather** to **Read**. Leave every other module without access.
4. Select **Create token** and copy it. It is shown only once.

A request that would change something is refused for this token.

## 2. Save the program

It needs Node.js 22 or later and no other package. Save it as `wall.mjs`:

```js
import { createServer } from 'node:http';

const YUVOMI = process.env.YUVOMI_URL.replace(/\/+$/, '');
const TOKEN = process.env.YUVOMI_TOKEN;
const ZONE = process.env.TIME_ZONE; // the time zone of your household, e.g. Europe/Berlin
const PORT = Number(process.env.PORT || 8090);

async function read(path) {
  const res = await fetch(YUVOMI + '/api/v1' + path, {
    headers: { Authorization: 'Bearer ' + TOKEN },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(path + ' answered ' + res.status);
  return res.json();
}

// Everything that comes from Yuvomi goes through this before it becomes HTML.
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');

// A stored time is a moment (it ends in Z or an offset), a time on the wall
// clock of the household, or just a day.
function local(value) {
  let text = String(value);
  if (/T.*(Z|[+-]\d\d:?\d\d)$/.test(text)) {
    text = new Date(text).toLocaleString('sv-SE', { timeZone: ZONE });
  }
  return { day: text.slice(0, 10), time: text.slice(11, 16) };
}

function eventsOf(day, events) {
  const rows = [];
  for (const event of events) {
    const start = local(event.start_datetime);
    const end = event.end_datetime ? local(event.end_datetime) : start;
    // An event that ends at midnight does not reach into the next day.
    const over = end.day === day && end.time === '00:00' && !event.all_day && start.day < day;
    if (start.day > day || end.day < day || over) continue;
    let time = 'All day';
    if (!event.all_day && start.time) {
      if (start.day === day) time = start.time;
      else if (end.day === day) time = 'until ' + end.time;
    }
    rows.push('<li><b>' + esc(time) + '</b> ' + esc(event.title) + '</li>');
  }
  return rows;
}

function tasksOf(members, users) {
  const rows = [];
  for (const member of members) {
    const user = users.find((u) => u.id === member.user_id);
    const row = (text) => rows.push('<li><b>' + esc(user ? user.display_name : '') + '</b> ' + esc(text) + '</li>');
    for (const task of member.open) row(task.title);
    // Yuvomi sends only the first tasks of each person, and how many there are.
    const more = member.open_count - member.open.length;
    if (more > 0) row(more + ' more');
  }
  return rows;
}

const list = (rows, empty) => (rows.length ? '<ul>' + rows.join('') + '</ul>' : '<p>' + empty + '</p>');

async function page() {
  const data = await read('/dashboard?audience=household&events_limit=12');
  const weather = await read('/weather').then((answer) => answer.data, () => null);
  const now = local(new Date().toISOString());
  const degrees = weather && weather.current
    ? '<p class="weather">' + esc(weather.current.temp) + '&deg; ' + esc(weather.city) + '</p>' : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Today</title>
<style>
body { margin: 0; padding: 24px; background: #111; color: #eee; font: 24px/1.4 -apple-system, Helvetica, Arial, sans-serif; }
h1 { margin: 0; font-size: 40px; }
h2 { margin: 32px 0 8px; font-size: 28px; }
ul { margin: 0; padding: 0; list-style: none; }
li { padding: 8px 0; border-bottom: 1px solid #444; }
b { display: inline-block; min-width: 220px; margin-right: 16px; }
.weather { float: right; margin: 0; font-size: 40px; }
.updated { color: #aaa; font-size: 18px; }
</style></head><body>
${degrees}<h1>${esc(now.day)}</h1>
<h2>Events</h2>${list(eventsOf(now.day, data.upcomingEvents), 'Nothing today')}
<h2>Tasks</h2>${list(tasksOf(data.wallTasks, data.users), 'Nothing to do')}
<p class="updated">Updated ${esc(now.time)}</p>
<script>
// Asks for the page again every five minutes and shows the answer it got.
// With no answer the last page stays, and "Updated" says how old it is.
function later() { setTimeout(refresh, 300000); }
function refresh() {
  var request = new XMLHttpRequest();
  request.open('GET', location.href);
  request.onerror = later;
  request.onload = function () {
    if (request.status !== 200) { later(); return; }
    document.open();
    document.write(request.responseText);
    document.close();
  };
  request.send();
}
later();
</script>
</body></html>`;
}

createServer(async (req, res) => {
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
  if (req.url !== '/') return res.writeHead(404).end();
  try {
    const html = await page();
    res.writeHead(200, headers).end(html);
  } catch (err) {
    console.error(err.message);
    res.writeHead(502, headers).end('<meta http-equiv="refresh" content="60"><p>Yuvomi does not answer.</p>');
  }
}).listen(PORT, () => console.log('Wall page on port ' + PORT));
```

## 3. Start it

Put the token into the environment of the program and not into the file:

```bash
YUVOMI_URL=http://192.168.1.10:3000 YUVOMI_TOKEN=your-token TIME_ZONE=Europe/Berlin node wall.mjs
```

Then open `http://<address of that computer>:8090/` on the tablet. The token stays in the
program: the tablet never receives it.

`TIME_ZONE` is the time zone set for your household. With a different one the times of events
are shifted.

## The fields it reads

| Field of `GET /api/v1/dashboard` | What it holds |
|---|---|
| `upcomingEvents` | The next events, at most 12 here, and the ones that ended today. A day with more than 12 events still ahead is cut |
| `wallTasks` | One entry per person: `open` holds the first open tasks that are due today or overdue, `open_count` how many there are |
| `users` | The members, for the name that belongs to `user_id` |

`GET /api/v1/weather` answers `{ "data": null }` as long as no weather is set up, and the page
leaves it out. Every other field is described in the OpenAPI document of your own instance, which
an administrator can open at `/api/v1/openapi.json`.

## Which browsers it was tried in

The page itself uses only HTML, CSS and script that a browser without ES2015 can read, and a test
in this repository holds that: `npm run test:browser-floor-page`. It ran against a real Yuvomi in
Chrome 156 on a computer, and in no other browser. It was **not** tried on a tablet with iOS 12,
because there was none at hand. If you run it on one, tell us on
[issue #3796](https://github.com/ulsklyc/yuvomi/issues/3796) how it went.
