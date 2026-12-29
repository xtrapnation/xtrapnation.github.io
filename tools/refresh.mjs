// Writes the newest numbers into index.html, so search engines, AI assistants and visitors without scripts see last
// night's lists too. It reads the file each tracker makes every night (data/front.json) and draws the lists with the
// page's own functions, so they look the same as when the page draws them itself.
//
//   node tools/refresh.mjs                                      from the public repositories (the nightly workflow)
//   node tools/refresh.mjs ../geometry-dash ../gorilla-tag ../terraria      from folders on this computer
//
// If anything about a game's data isn't right (missing, incomplete, days old, older than what the page has), that game
// stays as it is in the page, the others are still written, and it says what was wrong at the end. Numbers that
// couldn't be renewed for 25 days are taken out: they are too old to show. Nothing newer than the page: nothing is written.

import fs from 'node:fs';

const GAMES = [{ id: 'gd', repo: 'geometry-dash' }, { id: 'gt', repo: 'gorilla-tag' }, { id: 'tr', repo: 'terraria' }];
const FILE = new URL('../index.html', import.meta.url), folders = process.argv.slice(2);
const HOUR = 36e5, MAX_AGE = 72 * HOUR;       // a tracker that missed one or two nights is fine, longer isn't
const TOO_OLD = 25 * 24 * HOUR;               // numbers in the page that are older than this are taken out
const MIN_LEFT = 0.8;                         // fewer creators than this part of what the page has now: a broken list
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function read(g, folder) {
  if (folder) return JSON.parse(fs.readFileSync(`${folder}/data/front.json`, 'utf8'));
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(`https://raw.githubusercontent.com/xtrapnation/${g.repo}/HEAD/data/front.json`, { signal: AbortSignal.timeout(20e3) });
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      return await r.json();
    } catch (e) { if (attempt === 3) throw e; await sleep(attempt * 5e3); }
  }
}

// What's wrong with a front.json, or '' when it can be used. now = what the page has: { night, creators }
function problem(d, now) {
  const count = (n) => Number.isSafeInteger(n) && n > 0, text = (s) => typeof s === 'string' && s.trim() !== '';
  const time = typeof d?.updatedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(d.updatedAt) ? Date.parse(d.updatedAt) : NaN;
  if (Number.isNaN(time)) return 'there is no proper date in it (updatedAt)';
  if (time > Date.now() + HOUR) return `its date is in the future (${d.updatedAt})`;
  if (d.updatedAt < now.night) return `it is older (${d.updatedAt}) than what the page has (${now.night})`;
  if (time < Date.now() - MAX_AGE) return `it is from ${d.updatedAt}, more than ${MAX_AGE / HOUR / 24} days ago. Does the tracker's nightly update still work?`;
  if (!count(d.creators)) return 'the number of creators is missing';
  if (d.creators < now.creators * MIN_LEFT) return `it has ${d.creators} creators and the page has ${now.creators}. If that's right, change data-creators in index.html by hand`;
  const who = (c) => c && text(c.name) && typeof c.page === 'string' && !/[\s/?#\\]/.test(c.page);
  const pic = (p) => p === '' || typeof p === 'string' && /^(https:\/\/yt3\.(ggpht|googleusercontent)\.com\/[^\s\\]+|[\w/-]+)$/.test(p);
  const { top, milestones, videos } = d;
  if (!Array.isArray(top) || top.length !== 10) return `the top 10 has ${Array.isArray(top) ? top.length : 'no'} creators`;
  if (!top.every((c, i) => who(c) && pic(c.pic) && count(c.rank) && count(c.subs) && (!i || c.rank > top[i - 1].rank && c.subs <= top[i - 1].subs))) return 'the top 10 is incomplete or not in order';
  if (!Array.isArray(milestones) || milestones.length > 8 || !milestones.every((m) => who(m) && pic(m.pic) && count(m.subs) && /^\d{4}-\d\d-\d\d$/.test(m.day) && Date.parse(m.day))) return 'the milestones are missing or incomplete';
  if (!Array.isArray(videos) || videos.length > 4 || !videos.every((v) => who(v) && text(v.title) && /^[\w-]{11}$/.test(v.id) && count(v.views))) return 'the videos are missing or incomplete';
  return '';
}

async function refresh() {
  if (folders.length && folders.length !== GAMES.length) throw new Error(`give a folder for each tracker (${GAMES.map((g) => g.repo).join(', ')}), or none`);
  const before = fs.readFileSync(FILE, 'utf8');
  // the page's own functions, up to where it starts working with the page (the last match: a name in the lists could say the same)
  const from = before.lastIndexOf('  const esc = (s)'), to = before.lastIndexOf('  // the number of creators, and everything');
  if (from < 0 || to < from) throw new Error("the page's script has changed: its functions can't be found (see refresh.mjs)");
  const parts = {};                                                 // element id → what draw() put in it
  const part = (id) => parts[id] ||= { dateTime: '', innerHTML: '', querySelectorAll: () => [] };
  const draw = new Function('$', before.slice(from, to) + '\nreturn draw;')((s) => part(s.slice(1)));

  // both files first, and everything that's wrong with them in one message
  const wrong = [];
  for (const [i, g] of GAMES.entries()) {
    const now = new RegExp(`<section data-in="${g.id}" id="${g.id}"[^>]* data-night="([^"]*)" data-creators="(\\d+)"`).exec(before);
    if (!now) throw new Error(`the part of ${g.repo} can't be found in the page`);
    let why;
    try { g.data = await read(g, folders[i]); why = problem(g.data, { night: now[1], creators: Number(now[2]) }); }
    catch (e) { why = `it can't be read (${e.code || e.cause?.code || (e instanceof SyntaxError ? 'not proper JSON' : e.message)})`; }
    g.creators = why ? Number(now[2]) : g.data.creators;
    if (why) { wrong.push(`${g.repo}/data/front.json: ${why}`); g.data = null; g.old = Date.parse(now[1]) < Date.now() - TOO_OLD; }
  }

  let html = before;
  const swap = (what, by) => { let n = 0; html = html.replace(what, (...m) => { n++; return by(...m); }); if (n !== 1) throw new Error(`${what} isn't in the page`); };
  for (const g of GAMES) {
    if (!g.data) {
      if (!g.old) continue;
      // names and links stay; the numbers, the bars' lengths, the milestones and the videos go. New data brings them back.
      swap(new RegExp(`(<div class="axis" id="${g.id}-axis"[^>]*>).*?</div>`), (_, a) => a + '</div>');
      swap(new RegExp(`(<ol [^>]*id="${g.id}-top">)([^]*?)</ol>`), (_, a, list) => a + list.replace(/style="--w:[\d.]+"/g, 'style="--w:0.1"').replace(/<span title="[\d,]+ subscribers">[^<]*<span class="sr">[^<]*<\/span><\/span>/g, '') + '</ol>');
      for (const name of ['steps', 'vids']) {
        swap(new RegExp(`(<ul [^>]*id="${g.id}-${name}">)[^]*?</ul>`), (_, a) => a + '</ul>');
        swap(new RegExp(`(<section class="band" data-in="${g.id}" id="${g.id}-${name}-part" aria-labelledby="[^"]*")(?: hidden)?>`), (_, a) => a + ' hidden>');
      }
      continue;
    }
    const d = g.data, p = (name) => parts[`${g.id}-${name}`];
    draw({ id: g.id, path: `/${g.repo}/` }, d);
    swap(new RegExp(`(<section data-in="${g.id}" id="${g.id}"[^>]* data-night=")[^"]*(" data-creators=")\\d+`), (_, a, b) => a + d.updatedAt + b + d.creators);
    swap(new RegExp(`<time id="${g.id}-day"[^>]*>[^<]*</time>`), () => `<time id="${g.id}-day" datetime="${p('day').dateTime}">${p('day').textContent}</time>`);
    swap(new RegExp(`(<div class="axis" id="${g.id}-axis"[^>]*>).*?</div>`), (_, a) => a + p('axis').innerHTML + '</div>');
    for (const [name, tag] of [['top', 'ol'], ['steps', 'ul'], ['vids', 'ul']]) swap(new RegExp(`(<${tag} [^>]*id="${g.id}-${name}">)[^]*?</${tag}>`), (_, a) => a + p(name).innerHTML.replaceAll('</li><li>', '</li>\n<li>') + `</${tag}>`);
    for (const name of ['steps', 'vids']) swap(new RegExp(`(<section class="band" data-in="${g.id}" id="${g.id}-${name}-part" aria-labelledby="[^"]*")(?: hidden)?>`), (_, a) => a + (p(name + '-part').hidden ? ' hidden>' : '>'));
  }
  const all = GAMES.reduce((n, g) => n + g.creators, 0).toLocaleString('en-US');
  swap(/(<span id="count">)[\d,]+/, (_, a) => a + all);
  for (const g of GAMES) swap(new RegExp(`(<i id="${g.id}-n">)[\\d,]+`), (_, a) => a + g.creators.toLocaleString('en-US'));
  // the texts for Google and link previews: a full hundred with a plus
  const about = Math.floor(Number(String(all).replace(/\D/g, '')) / 100) * 100;
  for (const what of ['name="description"', 'property="og:description"']) swap(new RegExp(`(<meta ${what} content="[^"]*?)[\\d,]+\\+`), (_, a) => a + about.toLocaleString('en-US') + '+');
  if (html !== before) fs.writeFileSync(FILE, html);
  if (wrong.length) throw new Error(wrong.join(' | '));
  console.log(html === before ? 'Nothing new' : `index.html has the newest numbers (${all} creators)`);
}

refresh().catch((e) => {
  console.error(`${process.env.GITHUB_ACTIONS ? '::error::' : ''}Not everything on the front page could be renewed. ${e.message}`);
  process.exitCode = 1;
});
