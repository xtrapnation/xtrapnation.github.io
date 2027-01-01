// YouTube lets a site keep its public numbers for 30 days, and a public repository keeps every version of every file.
// So only the newest numbers stay in the history: this writes the branch again with older versions of index.html without
// their numbers, and puts today's page on top as one commit. What people changed in the code stays, commit by commit, and
// the files themselves end up exactly the same. (The trackers have the same script: scripts/clean-history.mjs.)
//
//   node tools/clean-history.mjs [ref …]
//
// Nothing is pushed and no branch moves. It prints the new commit of every ref (HEAD when none is given), one per line;
// the workflow pushes it. When something doesn't add up it prints nothing and ends with an error.
import { execFileSync, spawn } from 'node:child_process';

const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'inherit'] });
const text = (...args) => git(args).toString('utf8').trim();

// index.html without the parts tools/refresh.mjs writes (and the same parts in the versions from before that)
export function withoutNumbers(html) {
  if (!html.includes('id="count"')) return html;              // (the first page had no numbers)
  return html
    .replace(/(<(?:body|section)\b[^>]* data-night=")[^"]*"/g, '$1"').replace(/(<section\b[^>]* data-creators=")\d+"/g, '$1"')
    .replace(/<time id="((?:(?:g[dt]|tr)-)?day)"[^>]*>[^<]*<\/time>/g, '<time id="$1"></time>')
    .replace(/(<div class="axis" id="(?:(?:g[dt]|tr)-)?axis"[^>]*>).*?<\/div>/g, '$1</div>')
    .replace(/(<(ol|ul)\b[^>]* id="(?:(?:g[dt]|tr)-)?(?:top|steps|vids)"[^>]*>|<(ol|ul) id="(?:(?:g[dt]|tr)-)?(?:top|steps|vids)"[^>]*>)[^]*?<\/(?:ol|ul)>/g, (_, open, a, b) => `${open}</${a || b}>`)
    .replace(/(<section class="band"[^>]* id="(?:(?:g[dt]|tr)-)?(?:steps|vids)-part"[^>]*?) hidden>/g, '$1>')
    .replace(/(<span id="count">|<i id="(?:g[dt]|tr)-n">)[\d,]+/g, '$1')
    .replace(/(<meta (?:name|property)="(?:og:)?description" content="[^"]*?)[\d,]+\+/g, '$1');
}
const MIXED = { 'index.html': withoutNumbers };      // ours, with some of the numbers in it: it stays, without those
const seen = new Map();                 // a version of one of those -> the same without numbers
const clean = (file, oid) => { const key = file + oid; if (!seen.has(key)) seen.set(key, MIXED[file](git(['cat-file', 'blob', oid]).toString('latin1'))); return seen.get(key); };

// ── Read every commit ─────────────────────────────────────
if (text('rev-parse', '--is-shallow-repository') !== 'false') throw new Error('This copy only has the last commits, so the ones before would be lost (see fetch-depth in the workflow)');
const refs = process.argv.slice(2); if (!refs.length) refs.push('HEAD');
const tips = refs.map((r) => text('rev-parse', '--verify', `${r}^{commit}`));
const raw = git(['fast-export', '--no-data', '--show-original-ids', '--signed-tags=strip', '--reencode=no', '--no-renames', ...new Set(refs)]);
const commits = []; let at = 0, c = null;
const line = () => { const end = raw.indexOf(10, at), s = raw.toString('latin1', at, end); at = end + 1; return s; };
while (at < raw.length) {
  const l = line(), [word] = l.split(' ', 1), rest = l.slice(word.length + 1);
  if (word === 'commit') commits.push(c = { parents: [], changes: [] });
  else if (word === 'reset' || word === 'feature' || word === 'done') c = null;
  else if (word === 'tag' || word === 'blob' || word === 'deleteall') throw new Error(`"${l}" isn't expected here`);
  else if (word === 'data') { const n = +rest; if (c) c.message = raw.subarray(at, at + n); at += n; }
  else if (!c || !l) continue;
  else if (word === 'mark') c.mark = rest;
  else if (word === 'original-oid') c.oid = rest;
  else if (word === 'author' || word === 'committer') c[word] = l;
  else if (word === 'encoding') c.encoding = l;
  else if (word === 'from' || word === 'merge') c.parents.push(rest);
  else if (word === 'M') { const [mode, oid] = rest.split(' ', 2); c.changes.push({ mode, oid, path: rest.slice(mode.length + oid.length + 2) }); }
  else if (word === 'D') c.changes.push({ path: rest });
  else throw new Error(`"${l}" isn't expected here`);
}

// ── Write them again ──────────────────────────────────────
const out = [], put = (s) => out.push(typeof s === 'string' ? Buffer.from(s, 'latin1') : s), blob = (s) => { const b = Buffer.from(s, 'latin1'); put(`data ${b.length}\n`); put(b); put('\n'); };
const now = new Map(), mixed = new Map(), ancestors = new Map();       // old mark -> new mark; new mark -> its versions of the mixed files, and everything before it
let kept = 0;
for (const x of commits) {
  const parents = [...new Set(x.parents.map((m) => { if (!now.has(m)) throw new Error('a commit comes before its parent'); return now.get(m); }).filter(Boolean))];
  const first = now.get(x.parents[0]) || null, was = (first && mixed.get(first)) || {}, is = { ...was };
  const changes = x.changes.filter((f) => {
    if (!Object.hasOwn(MIXED, f.path)) return true;
    is[f.path] = f.oid ? clean(f.path, f.oid) : undefined; return is[f.path] !== was[f.path];
  });
  const real = parents.filter((p) => p === first || !(first && ancestors.get(first).has(p)));       // a merge with something that's in already isn't one any more
  if (!changes.length && real.length < 2) { now.set(x.mark, first || real[0] || null); continue; }      // only numbers: gone
  now.set(x.mark, x.mark); mixed.set(x.mark, is); ancestors.set(x.mark, new Set([x.mark, ...real.flatMap((p) => [...ancestors.get(p)])])); kept++;
  if (!real.length) put('reset refs/clean/work\n');
  put(`commit refs/clean/work\nmark ${x.mark}\n${x.author}\n${x.committer}\n${x.encoding ? x.encoding + '\n' : ''}data ${x.message.length}\n`); put(x.message); put('\n');
  real.forEach((p, i) => put(`${i ? 'merge' : 'from'} ${p}\n`));
  for (const f of changes) if (!f.oid) put(`D ${f.path}\n`); else if (Object.hasOwn(MIXED, f.path)) { put(`M ${f.mode} inline ${f.path}\n`); blob(is[f.path]); } else put(`M ${f.mode} ${f.oid} ${f.path}\n`);
  put('\n');
}
const byOid = new Map(commits.map((x) => [x.oid, x]));
tips.forEach((t, i) => { const m = now.get(byOid.get(t).mark); if (!m) throw new Error('nothing is left of ' + refs[i]); put(`reset refs/clean/${i}\nfrom ${m}\n\n`); });
await new Promise((done, fail) => {
  const p = spawn('git', ['fast-import', '--quiet', '--force', '--done'], { stdio: ['pipe', 'inherit', 'inherit'] });
  p.on('error', fail); p.on('close', (code) => (code ? fail(new Error('git fast-import: ' + code)) : done())); p.stdin.on('error', () => {}); p.stdin.end(Buffer.concat([...out, Buffer.from('done\n')]));
});

// ── Today's files on top ──────────────────────────────────
const result = tips.map((tip, i) => {
  const code = text('rev-parse', `refs/clean/${i}`), x = byOid.get(tip), tree = text('rev-parse', `${tip}^{tree}`);
  const differ = git(['diff-tree', '-r', '--no-renames', '--name-only', '-z', code, tip]).toString('utf8').split('\0').filter(Boolean), odd = differ.filter((f) => !Object.hasOwn(MIXED, f));
  if (odd.length) throw new Error(`${refs[i]}: ${odd.length} files that aren't numbers would change: ${odd.slice(0, 5).join(', ')}`);
  for (const f of differ) if (Object.hasOwn(MIXED, f) && clean(f, text('rev-parse', `${tip}:${f}`)) !== git(['cat-file', 'blob', `${code}:${f}`]).toString('latin1')) throw new Error(`${refs[i]}: ${f} would change`);
  if (!differ.length) return code;
  // the night's own commit when that's the last one, otherwise one with the same date
  const own = now.get(x.mark) !== x.mark, who = own ? x : { ...x, author: x.author.replace(/^author .*?> /, 'author github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com> ') };
  const [, name, email, date] = /^author (.*) <(.*)> (.*)$/.exec(Buffer.from(who.author, 'latin1').toString('utf8'));
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date };
  return execFileSync('git', ['commit-tree', tree, '-p', code, '-F', '-'], { input: own ? x.message : 'Newest numbers from YouTube\n', env }).toString().trim();
});
for (const r of text('for-each-ref', '--format=%(refname)', 'refs/clean/').split('\n').filter(Boolean)) git(['update-ref', '-d', r]);
console.error(`${commits.length} commits, ${kept} of them with more than numbers`);
console.log(result.join('\n'));
