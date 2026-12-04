// 公開ページを iframe で開いて動かし、確かめたい値を JSON にまとめて <pre id="result"> に出す。
// test_pages.py が __probe.html?check=... として開き、Chromium の --dump-dom で結果を受け取る。
// データの件数には頼らず、JSON から求めた値と画面の表示を比べる（データを更新してもテストを直さなくてよいように）。
const params = new URLSearchParams(location.search);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arr = v => Array.isArray(v) ? v : (v ? [v] : []);
const songsOf = live => ['setlist', 'encore', 'Wencore']
  .flatMap(k => arr(live[k]).filter(Boolean).flatMap(t => typeof t === 'object' ? t.medley : [t]));
const json = name => fetch(name).then(r => r.json());
// フルで歌った曲（ショートの印がなく、メドレーでもない）と、ショート・メドレーで歌った曲
const fullSongsOf = live => ['setlist', 'encore', 'Wencore'].flatMap(k => arr(live[k]).filter(Boolean)
  .map((t, i) => (typeof t === 'string' && !arr(live.marks).some(m => m.short && m.part === k && m.no === i + 1 && !m.sub)) ? t : null)
  .filter(Boolean));
// 別バージョン（same_as）を元の曲名にする関数と、未回収・回収率で数える曲（別バージョンとカバー曲を除く）
const baseOf = songs => { const m = new Map(songs.filter(s => s.same_as).map(s => [s.title, s.same_as])); return t => m.get(t) || t; };
const countedSongsIn = songs => songs.filter(s => !s.same_as && !s.cover);
const partialSongsOf = live => ['setlist', 'encore', 'Wencore'].flatMap(k => arr(live[k]).filter(Boolean)
  .flatMap((t, i) => typeof t === 'object' ? t.medley
    : arr(live.marks).some(m => m.short && m.part === k && m.no === i + 1 && !m.sub) ? [t] : []));

async function waitFor(fn, timeout = 20000) {
  const start = Date.now();
  for (;;) {
    let v;
    try { v = fn(); } catch (e) { v = null; }
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('timeout: ' + fn.toString().slice(0, 120));
    await sleep(50);
  }
}

function openPage(src) {
  return new Promise(resolve => {
    const f = document.createElement('iframe');
    f.style.width = '1200px';
    f.style.height = '800px';
    f.src = src;
    f.onload = () => resolve(f.contentWindow);
    document.body.appendChild(f);
  });
}

// 表の行数が変わらなくなるまで待つ
async function stableRows(doc, selector) {
  let last = -1, same = 0;
  for (;;) {
    const n = doc.querySelectorAll(selector).length;
    if (n > 0 && n === last) { if (++same >= 4) return n; } else { same = 0; last = n; }
    await sleep(100);
  }
}

const checks = {
  // トップ：数字のまとめ・今日の出来事・これからの予定・最近の公演
  async index() {
    const [songs, lives, events] = await Promise.all(['song.json', 'setlist.json', 'event.json'].map(json));
    const w = await openPage('index.html');
    const doc = w.document;
    await waitFor(() => doc.querySelectorAll('#stats b').length === 3 && doc.querySelector('#recent li'));
    const ids = new Set(lives.map(l => l.id));
    const recentLinks = [...doc.querySelectorAll('#recent a')].map(a => new URL(a.href).searchParams.get('id'));
    const now = new Date();
    return {
      stats: [...doc.querySelectorAll('#stats b')].map(b => Number(b.textContent)),
      expectedStats: [songs.length, lives.length, events.length],
      todayLabel: doc.getElementById('todayLabel').textContent,
      expectedTodayLabel: `（${now.getMonth() + 1}月${now.getDate()}日）`,
      todayFilled: !!doc.querySelector('#today li, #today .none'),
      upcomingFilled: !!doc.querySelector('#upcoming li, #upcoming .none'),
      recentCount: recentLinks.length,
      recentLinksValid: recentLinks.every(id => ids.has(id)),
    };
  },

  // 楽曲一覧：検索欄での絞り込みと、並べ替え（見出しの印と並び順）
  async songs() {
    const w = await openPage('songs.html');
    const doc = w.document;
    const total = await stableRows(doc, '#songTable tr');
    const rows = () => [...doc.querySelectorAll('#songTable tr')];
    const visible = () => rows().filter(tr => !tr.hidden);
    const search = doc.getElementById('songSearch');
    const setSearch = value => { search.value = value; search.dispatchEvent(new Event('input')); };

    // 3行目の曲名で絞り込む
    const term = rows()[2].querySelector('td').textContent.trim();
    setSearch(term);
    const filtered = {
      term,
      shown: visible().length,
      allMatch: visible().every(tr => tr.textContent.toLowerCase().includes(term.toLowerCase())),
      countText: doc.getElementById('songCount').textContent,
    };
    setSearch('このことばを含む曲はない' + Date.now());
    const none = visible().length;
    setSearch('');
    const cleared = { shown: visible().length, countText: doc.getElementById('songCount').textContent };

    // 披露回数の見出しを2回押す（押すたびに向きが変わる）
    const th = doc.querySelector('th[data-col="performanceCount"]');
    const counts = () => rows().map(tr => Number(tr.querySelectorAll('td')[1].textContent));
    th.click();
    const first = { sort: th.getAttribute('aria-sort'), counts: counts() };
    th.click();
    const second = { sort: th.getAttribute('aria-sort'), counts: counts() };
    const others = [...doc.querySelectorAll('th[aria-sort]')].length;
    return { total, filtered, none, cleared, first, second, sortedHeaders: others };
  },

  // ツアー比較：セットリストのページの「ツアー比較で見る」から開くと、そのツアーが選ばれている
  async tour() {
    const lives = await json('setlist.json');
    const comparable = new Set((await json('tours.json')).groups.flatMap(g => g.tours));
    const byTour = {};
    lives.forEach(l => { if (l.tourtitle) (byTour[l.tourtitle] = byTour[l.tourtitle] || []).push(l); });
    const [tour, members] = Object.entries(byTour).find(([t, ls]) => ls.length > 1 && comparable.has(t));
    // ツアー比較に載っていないシリーズの公演には、リンクを出さない
    const [, others] = Object.entries(byTour).find(([t, ls]) => ls.length > 1 && !comparable.has(t)) || [];
    let otherLinks = null;
    if (others) {
      const o = await openPage(`sub/setlist.html?id=${encodeURIComponent(others[0].id)}`);
      await waitFor(() => o.document.querySelector('.sl-same'));
      otherLinks = [...o.document.querySelectorAll('.actions a')].filter(a => a.textContent.includes('ツアー比較')).length;
    }
    const s = await openPage(`sub/setlist.html?id=${encodeURIComponent(members[0].id)}`);
    const link = await waitFor(() => [...s.document.querySelectorAll('.actions a')].find(a => a.textContent.includes('ツアー比較')));
    const w = await openPage(link.href);
    const select = await waitFor(() => {
      const el = w.document.getElementById('tourSelect');
      return el && el.value ? el : null;
    });
    const rows = await stableRows(w.document, '#concertTable tr, #setlistContainer tr');
    return { tour, selected: select.value, concerts: members.length, rows, otherLinks };
  },

  // イベント一覧：年と大分類で絞り込むと、表の行がすべて条件に合い、件数の表示とも合う
  async event() {
    const w = await openPage('event.html');
    const doc = w.document;
    await stableRows(doc, '#eventTable tr');
    await sleep(300);
    const count = () => Number(doc.querySelector('#resultCount b').textContent);
    const dataRows = () => [...doc.querySelectorAll('#eventTable tr')].slice(1)
      .map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent.trim()));
    const before = { count: count(), rows: dataRows().length };

    // 表の1行目の年・大分類で絞り込む（必ず1件以上残る）
    const [year, , , , , class1] = dataRows().find(r => r[0] && r[5]);
    const check = id => {
      const cb = doc.getElementById(id);
      cb.checked = true;
      cb.dispatchEvent(new Event('change'));
    };
    check(`year-${year}`);
    check(`class1-${class1}`);
    await sleep(300);
    const rows = dataRows();
    const after = {
      year, class1, count: count(), rows: rows.length,
      allMatch: rows.every(r => r[0] === year && r[5] === class1),
      labels: [...doc.querySelectorAll('.dd.active .sel')].map(s => s.textContent),
    };
    doc.getElementById('clearFilters').click();
    await sleep(300);
    const cleared = { count: count(), rows: dataRows().length, active: doc.querySelectorAll('.dd.active').length };
    // セットリストのあるイベントだけ：どの行にもセットリストのリンクがあり、件数が event.json の id のある件数と合う
    const events = await json('event.json');
    const only = doc.getElementById('setlistOnly');
    only.checked = true; only.dispatchEvent(new Event('change'));
    await sleep(300);
    const linkRows = [...doc.querySelectorAll('#eventTable tr')].slice(1);
    const setlistOnly = {
      count: count(), rows: linkRows.length,
      allLinked: linkRows.every(tr => tr.querySelector('a.setlist-link')),
      expected: events.filter(e => e.id && ['小倉唯', 'ゆいかおり', '石原夏織'].some(a => [].concat(e.Artist).includes(a))).length,
    };
    doc.getElementById('clearFilters').click();
    await sleep(300);
    const cleared2 = { count: count(), checked: only.checked };
    return { before, after, cleared, setlistOnly, cleared2 };
  },

  // セットリスト：「初披露」「○回目」のラベルが、それまでの公演で歌った回数と合う。見つからない公演の表示
  async setlist() {
    const lives = (await json('setlist.json')).sort((a, b) => a.id.localeCompare(b.id));
    const labelsOf = async id => {
      const w = await openPage(`sub/setlist.html?id=${encodeURIComponent(id)}`);
      await waitFor(() => w.document.querySelectorAll('#liveInfo .song').length);
      return [...w.document.querySelectorAll('#liveInfo .song')].map(li => [
        li.querySelector('.title').textContent, li.querySelector('.tag.first, .tag.cnt').textContent]);
    };
    // 歌った回数で数える（1 公演で同じ曲を 2 回歌ったら、その公演の中で上から順に数える）
    const expectedOf = id => {
      const before = lives.slice(0, lives.findIndex(l => l.id === id)).flatMap(songsOf);
      const seen = [];
      return songsOf(lives.find(l => l.id === id)).map(title => {
        seen.push(title);
        const n = before.filter(t => t === title).length + seen.filter(t => t === title).length;
        return [title, n === 1 ? '初披露' : `${n}回目`];
      });
    };
    // 最初の公演・中ほどの公演・最後の公演と、同じ曲を 2 回歌った公演（あれば）
    const twice = lives.find(l => new Set(songsOf(l)).size < songsOf(l).length);
    const picks = [lives[0], lives[Math.floor(lives.length / 2)], lives[lives.length - 1], twice].filter(Boolean).map(l => l.id);
    const out = {};
    for (const id of picks) out[id] = { actual: await labelsOf(id), expected: expectedOf(id) };

    const message = async query => {
      const w = await openPage(`sub/setlist.html${query}`);
      return (await waitFor(() => w.document.querySelector('#liveInfo p'))).textContent;
    };
    return { lives: out, notFound: await message('?id=0000000000'), noId: await message('') };
  },

  // 作家：一覧の人数と曲数、絞り込み、作家ごとのページの曲と担当、楽曲一覧・披露一覧からのリンク
  async writers() {
    const songs = await json('song.json');
    // JSON から作家ごとの曲を数える（ページと同じまとめ方を、ここでも独立に求める）
    const key = n => String(n).normalize('NFKC').replace(/\s*\([^()]*\)\s*$/, '').trim();
    const names = v => arr(v).flatMap(x => String(x).split(' / ')).map(t => t.trim()).filter(Boolean);
    const expected = new Map();
    songs.forEach(song => {
      const keys = new Set(['lyrics', 'music', 'arranger'].flatMap(f => names(song[f]).map(key)));
      keys.forEach(k => expected.set(k, (expected.get(k) || 0) + 1));
    });

    const w = await openPage('writers.html');
    const doc = w.document;
    await stableRows(doc, '#writerTable tbody tr');
    const rows = () => [...doc.querySelectorAll('#writerTable tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.textContent.trim()));
    const all = rows();
    const listMatches = all.every(([name, n]) => expected.get(name) === Number(n));
    const sortedByCount = all.every((r, i) => i === 0 || Number(all[i - 1][1]) >= Number(r[1]));

    // 表記が 2 通りある作家（あれば）と、いちばん曲の多い作家
    const variant = [...expected.keys()].find(k => new Set(songs.flatMap(s => ['lyrics', 'music', 'arranger']
      .flatMap(f => names(s[f]))).filter(n => key(n) === k)).size > 1);
    const top = all[0][0];

    const search = doc.getElementById('writerSearch');
    search.value = top; search.dispatchEvent(new Event('input'));
    const searched = rows().map(r => r[0]);
    search.value = ''; search.dispatchEvent(new Event('input'));
    const yui = doc.getElementById('w-yui'); yui.checked = true; yui.dispatchEvent(new Event('change'));
    const yuiRows = rows();
    const yuiSongs = songs.filter(s => s.artist === '小倉唯');
    const yuiTotal = new Set(yuiSongs.flatMap(s => ['lyrics', 'music', 'arranger'].flatMap(f => names(s[f]).map(key)))).size;

    const writerPage = async name => {
      const p = await openPage(`sub/writer.html?name=${encodeURIComponent(name)}`);
      await stableRows(p.document, '#songTable tbody tr');
      const titles = [...p.document.querySelectorAll('#songTable tbody tr td:first-child')].map(td => td.textContent);
      const roles = [...p.document.querySelectorAll('#songTable tbody tr')].map(tr => tr.querySelectorAll('td')[2].textContent);
      const exp = songs.filter(s => ['lyrics', 'music', 'arranger'].some(f => names(s[f]).map(key).includes(name)));
      const expRoles = exp.map(s => [['lyrics', '作詞'], ['music', '作曲'], ['arranger', '編曲']]
        .filter(([f]) => names(s[f]).map(key).includes(name)).map(([, l]) => l).join('・'));
      return { name, titles: [...titles].sort(), expected: exp.map(s => s.title).sort(),
               rolesOk: titles.every((t, i) => roles[i] === expRoles[exp.findIndex(s => s.title === t)]),
               heading: p.document.getElementById('title').textContent };
    };
    const missing = await openPage('sub/writer.html?name=' + encodeURIComponent('いない作家' + Date.now()));
    const missingText = (await waitFor(() => missing.document.querySelector('#writerInfo .sr-note'))).textContent;

    // 楽曲一覧と披露一覧の作家名がリンクになっている
    const sp = await openPage('songs.html');
    await stableRows(sp.document, '#songTable tr');
    const firstLink = sp.document.querySelector('#songTable a.writer');
    const s0 = songs.find(s => s.artist === '小倉唯');
    const se = await openPage(`sub/search.html?name=${encodeURIComponent(s0.title)}`);
    const seLinks = await waitFor(() => [...se.document.querySelectorAll('#songInfo a.writer')].length ? [...se.document.querySelectorAll('#songInfo a.writer')] : null);
    return {
      count: all.length, expectedCount: expected.size, listMatches, sortedByCount, top, searched,
      yuiCount: yuiRows.length, yuiTotal,
      topPage: await writerPage(top), variantPage: variant ? await writerPage(variant) : null,
      missingText,
      songsLink: firstLink ? decodeURIComponent(new URL(firstLink.href).searchParams.get('name')) === key(firstLink.textContent) : false,
      searchLinks: seLinks.map(a => [a.textContent, new URL(a.href).pathname.endsWith('/sub/writer.html')]),
      searchExpected: names(s0.lyrics).length + names(s0.music).length + names(s0.arranger).length,
    };
  },

  // 未回収チェック：ショート・メドレーで歌った曲は最初は未回収で、印が付く。切り替えると回収済みになる
  async checklist() {
    const [lives, songs, checklist] = await Promise.all([json('setlist.json'), json('song.json'), json('checklist.json')]);
    const yui = new Set(countedSongsIn(songs).filter(s => s.artist === '小倉唯').map(s => s.title));
    const base = baseOf(songs);
    const ids = checklist['小倉唯'].flatMap(g => g.lives.map(l => l.id));
    // ショート・メドレーだけで歌った唯ソロの曲がある公演を選ぶ
    const fullOf = l => fullSongsOf(l).map(base), partialOf = l => partialSongsOf(l).map(base);
    const live = lives.find(l => ids.includes(l.id) && partialOf(l).some(t => yui.has(t) && !fullOf(l).includes(t)));
    const full = new Set(fullOf(live)), all = new Set(songsOf(live).map(base));
    // 別バージョンとカバー曲は、未回収の一覧に出ない
    const hidden = songs.filter(s => s.artist === '小倉唯' && (s.same_as || s.cover)).map(s => s.title);
    try { localStorage.removeItem('yk-count-partial'); } catch (e) {}
    const w = await openPage('my.html?lives=' + live.id);
    const doc = w.document;
    const items = () => [...doc.querySelectorAll('#searchResults li')];
    await waitFor(() => items().length);
    const missing = items().map(li => li.querySelector('a').textContent);
    const tagged = items().filter(li => li.querySelector('.partial-tag')).map(li => li.querySelector('a').textContent);
    const toggle = doc.querySelector('.cl-partial-toggle');
    const toggleDefault = toggle.checked;
    toggle.click();
    const missingAll = items().map(li => li.querySelector('a').textContent);
    toggle.click();
    // オンラインの公演だけを選ぶと、そこで歌った曲もすべて未回収で「オンラインのみ」の印が付く
    const online = lives.find(l => ids.includes(l.id) && l.venue === 'オンライン開催');
    let onlineResult = null;
    if (online) {
      const o = await openPage('my.html?lives=' + online.id);
      const items2 = () => [...o.document.querySelectorAll('#searchResults li')];
      await waitFor(() => items2().length);
      const sung = new Set(songsOf(online).map(base));
      onlineResult = {
        missing: items2().length, expected: yui.size,
        tagged: items2().filter(li => [...li.querySelectorAll('.partial-tag')].some(t => t.textContent === 'オンラインのみ'))
          .map(li => li.querySelector('a').textContent).sort(),
        expectedTagged: [...yui].filter(t => sung.has(t)).sort(),
      };
    }
    return {
      live: live.id, toggleDefault, online: onlineResult, hiddenShown: missingAll.concat(missing).filter(t => hidden.includes(t)),
      missing: missing.length, expectedMissing: [...yui].filter(t => !full.has(t)).length,
      tagged: tagged.sort(), expectedTagged: [...yui].filter(t => !full.has(t) && all.has(t)).sort(),
      missingAll: missingAll.length, expectedMissingAll: [...yui].filter(t => !all.has(t)).length,
    };
  },

  // 自分の記録：共有 URL で開き、公演数・聴いた曲の種類・初めて聴いた曲の合計を JSON から求めた値と比べる
  async record() {
    const [lives, songs, checklist] = await Promise.all([json('setlist.json'), json('song.json'), json('checklist.json')]);
    const known = new Set(Object.values(checklist).flat().flatMap(g => g.lives.map(l => l.id)));
    const picked = lives.filter(l => known.has(l.id)).sort((a, b) => a.id.localeCompare(b.id));
    const ids = [picked[0], picked[Math.floor(picked.length / 2)], picked[picked.length - 1]].map(l => l.id);
    const catalog = new Set(countedSongsIn(songs).map(s => s.title));
    const base = baseOf(songs);
    // 最初はショート・メドレーを数えない
    try { localStorage.removeItem('yk-count-partial'); } catch (e) {}
    // オンラインの公演で歌った曲は数えない
    const inPerson = ids.map(id => lives.find(l => l.id === id)).filter(l => l.venue !== 'オンライン開催');
    const heard = new Set(inPerson.flatMap(fullSongsOf).map(base).filter(t => catalog.has(t)));
    const heardAll = new Set(inPerson.flatMap(songsOf).map(base).filter(t => catalog.has(t)));
    const w = await openPage('record.html?lives=' + [...ids, '9999999999'].join(','));
    const doc = w.document;
    await waitFor(() => doc.querySelector('#record .kpis'));
    const kpis = [...doc.querySelectorAll('#record .kpi b')].map(b => b.textContent);
    const fresh = [...doc.querySelectorAll('.rec-new')].reduce((n, d) => n + d.querySelectorAll('a').length, 0);
    // 切り替えると、ショート・メドレーも聴いた曲に数える
    const toggle = doc.querySelector('.cl-partial-toggle');
    const toggleDefault = toggle.checked;
    toggle.click();
    const kpisAll = [...doc.querySelectorAll('#record .kpi b')].map(b => b.textContent);
    toggle.click();
    const empty = await openPage('record.html?lives=');
    await waitFor(() => empty.document.querySelector('#record .rec-empty'));
    return {
      kpis: kpis.slice(0, 3), expectedKpis: [String(ids.length), null, String(heard.size)],
      toggleDefault, kpiAll: kpisAll[2], expectedAll: String(heardAll.size),
      lives: doc.querySelectorAll('.rec-lives > li').length, fresh, bars: doc.querySelectorAll('.rec-bar').length,
      shared: !doc.getElementById('clShared').hidden,
    };
  },

  // 全ページ共通：ナビゲーション（リンク先があり、今のページに印が付く）とフッター（データ更新の日付）
  async common() {
    const meta = await json('meta.json').catch(() => null);
    const pages = ['index.html', 'songs.html', 'writers.html', 'tour.html', 'event.html', 'calendar.html', 'my.html', 'my_c.html',
                   'my_f.html', 'record.html', 'sub/setlist.html?id=' + (await json('setlist.json'))[0].id, 'sub/search.html?name=Raise',
                   'sub/writer.html?name=' + encodeURIComponent('佐々木喫茶')];
    const out = {};
    for (const page of pages) {
      const w = await openPage(page);
      const doc = w.document;
      const updated = await waitFor(() => {
        const s = doc.querySelector('.site-footer .updated');
        return s && s.textContent !== '確認中' ? s.textContent : null;
      });
      const links = [...doc.querySelectorAll('.gnav a')];
      const status = await Promise.all(links.map(a => fetch(a.href, { method: 'HEAD' }).then(r => r.status)));
      out[page] = {
        links: links.map(a => new URL(a.href).pathname.split('/').pop()),
        status,
        current: links.filter(a => a.classList.contains('on')).map(a => new URL(a.href).pathname.split('/').pop()),
        updated,
      };
    }
    const d = meta ? new Date(meta.data_updated) : null;
    return { pages: out, expectedUpdated: d ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日` : null };
  },
};

(async () => {
  const pre = document.createElement('pre');
  pre.id = 'result';
  try {
    pre.textContent = JSON.stringify(await checks[params.get('check')]());
  } catch (e) {
    pre.textContent = JSON.stringify({ error: String(e && e.stack || e) });
  }
  document.body.appendChild(pre);
})();
