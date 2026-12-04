// 公開ページの共通処理。
// 選択肢やチェックボックスは、管理画面から書き出した tours.json / checklist.json から作る。

async function fetchJSON(path) {
  const response = await fetch(path);
  return response.json();
}

// ツアーセットリスト比較ページ（tour.html）の選択肢を作り、初期選択（なければ先頭）の比較表を表示する
async function renderTourOptions(select) {
  const data = await fetchJSON('tours.json');
  // tour.html?tour=ツアー名 で開いたときは、そのツアーを選ぶ（セットリストのページからのリンク用）
  const wanted = new URLSearchParams(window.location.search).get('tour');
  const all = data.groups.flatMap(group => group.tours);
  const initial = all.includes(wanted) ? wanted : data.default;
  for (const group of data.groups) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.group;
    for (const title of group.tours) {
      const option = document.createElement('option');
      option.value = title;
      option.textContent = title;
      option.selected = title === initial;
      optgroup.appendChild(option);
    }
    select.appendChild(optgroup);
  }
  if (select.value) select.dispatchEvent(new Event('change'));
}

// ---- 未回収楽曲チェックツール（my.html / my_c.html / my_f.html） ----

let songData;
let setlistData;

// 選んだ公演（公演 ID）は 3 ページで 1 つの記録として、ブラウザの localStorage に保存する。
// URL の ?lives=ID,ID,… で開いたときは「共有された選択」として表示し、自分の記録とは分けておく。
const CHECKLIST_KEY = 'yk-checklist-lives';
let checkedLives = new Set();
let sharedView = false;

function loadSavedLives() {
  try {
    const ids = JSON.parse(localStorage.getItem(CHECKLIST_KEY) || '[]');
    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch (e) {
    return new Set();
  }
}

function saveLives() {
  if (sharedView) return;
  try { localStorage.setItem(CHECKLIST_KEY, JSON.stringify([...checkedLives].sort())); } catch (e) {}
}

// 記録の内容をチェックボックスに反映し、選んだ公演のあるツアーを開く。ページにない ID は無視する。
function applyCheckedLives() {
  document.querySelectorAll('.checkbox').forEach(cb => { cb.checked = checkedLives.has(cb.id); });
  document.querySelectorAll('.cl-group').forEach(group => {
    if (group.querySelector('.checkbox:checked')) group.open = true;
  });
  checkMissingSongs();
}

// チェックボックスの状態を記録に移して保存し、結果を出し直す
function onChecklistChange() {
  document.querySelectorAll('.checkbox').forEach(cb => {
    if (cb.checked) checkedLives.add(cb.id); else checkedLives.delete(cb.id);
  });
  saveLives();
  checkMissingSongs();
}

function showSharedBanner() {
  const banner = document.getElementById('clShared');
  if (!banner) return;
  banner.hidden = !sharedView;
  banner.querySelector('.cl-shared-count').textContent = `${checkedLives.size}公演`;
}

function leaveSharedView() {
  sharedView = false;
  history.replaceState(null, '', location.pathname);
  showSharedBanner();
}

// 共有された選択で、自分の記録を置き換える
function saveSharedLives() {
  if (loadSavedLives().size && !confirm('今の自分の記録を、この共有された選択で置き換えます。よろしいですか？')) return;
  leaveSharedView();
  saveLives();
}

// 共有された選択の表示をやめて、自分の記録を出す
function backToMyLives() {
  leaveSharedView();
  checkedLives = loadSavedLives();
  refreshLives();
}

// 記録が変わったときに画面を作り直す処理（未回収チェックではチェックボックス、自分の記録のページではまとめ）
let refreshLives = applyCheckedLives;

// URL の ?lives= があれば共有された選択を、なければ保存した記録を読む。
// 3 ページのどこにもない公演 ID（消えた公演や打ち間違い）は除く。
function initCheckedLives(checklist) {
  const known = new Set(Object.values(checklist).flat().flatMap(group => group.lives.map(live => live.id)));
  const shared = new URLSearchParams(location.search).get('lives');
  sharedView = shared !== null;
  const ids = sharedView ? shared.split(',').map(id => id.trim()) : [...loadSavedLives()];
  checkedLives = new Set(ids.filter(id => known.has(id)));
}

// 今の記録（3 ページ分すべて）を URL にしてコピーする
async function copyChecklistUrl(button) {
  const url = `${location.origin}${location.pathname}?lives=${[...checkedLives].sort().join(',')}`;
  try {
    await navigator.clipboard.writeText(url);
    const label = button.textContent;
    button.textContent = 'コピーしました';
    setTimeout(() => { button.textContent = label; }, 2000);
  } catch (e) {
    prompt('この URL をコピーしてください', url);
  }
}

// ショートやメドレーで歌った曲を回収済みにするか（最初は未回収として数える）。このブラウザに覚えておく。
const PARTIAL_KEY = 'yk-count-partial';
let countPartial = false;
try { countPartial = localStorage.getItem(PARTIAL_KEY) === '1'; } catch (e) {}

function setCountPartial(on) {
  countPartial = on;
  try { localStorage.setItem(PARTIAL_KEY, on ? '1' : '0'); } catch (e) {}
  document.querySelectorAll('.cl-partial-toggle').forEach(cb => { cb.checked = on; });
  refreshLives();
}

// 別バージョン（song.json の same_as）は元の曲として数える。カバー曲（cover）は数えない。
let baseTitleOf = new Map();
function setSongRules(songs) {
  baseTitleOf = new Map(songs.filter(song => song.same_as).map(song => [song.title, song.same_as]));
}
const baseTitle = title => baseTitleOf.get(title) || title;
// 未回収・回収率で数える曲（別バージョンとカバー曲を除く）
const isCountedSong = song => !song.same_as && !song.cover;

// 公演で歌った曲を、フルで歌ったもの（full）と、ショートかメドレーの中で歌ったもの（partial）に分ける。
// 別バージョンは元の曲名に置きかえる。
function liveSongs(live) {
  const marks = live.marks || [];
  const isShort = (part, no, sub) => marks.some(m => m.short && m.part === part && m.no === no && (m.sub || 0) === sub);
  const full = [], partial = [];
  ['setlist', 'encore', 'Wencore'].forEach(part => {
    let arr = live[part];
    if (!Array.isArray(arr)) arr = arr ? [arr] : [];
    arr.forEach((item, i) => {
      if (typeof item === 'string') {
        (isShort(part, i + 1, 0) ? partial : full).push(baseTitle(item));
      } else if (item && Array.isArray(item.medley)) {
        partial.push(...item.medley.map(baseTitle));
      }
    });
  });
  return { full, partial };
}

// オンラインの公演（会場が「オンライン開催」）。そこで聴いた曲は、いつも未回収として数える
const isOnline = live => live.venue === 'オンライン開催';

// 回収済みとして数える曲（切り替えに合わせて、ショート・メドレーを含めるかが変わる）
function countedSongs(live) {
  if (isOnline(live)) return [];
  const { full, partial } = liveSongs(live);
  return countPartial ? full.concat(partial) : full;
}

function renderChecklist(container, groups) {
  // ツアー・シリーズごとに折りたためる行を作る。行を押すと公演のボタン（チェックボックス）が開く。
  // 最初は、いちばん新しいツアー（先頭）だけを開いておく。
  groups.forEach((group, index) => {
    const box = document.createElement('details');
    box.className = 'cl-group';
    box.open = index === 0;
    const summary = document.createElement('summary');
    const heading = document.createElement('h3');
    const strong = document.createElement('strong');
    strong.textContent = group.heading;
    heading.appendChild(strong);
    const badge = document.createElement('span');
    badge.className = 'cl-badge';
    summary.append(heading, badge);
    const lives = document.createElement('div');
    lives.className = 'cl-lives';
    group.lives.forEach(live => {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = live.id;
      checkbox.className = 'checkbox';
      checkbox.addEventListener('change', onChecklistChange);
      label.append(checkbox, live.label);
      lives.append(label, ' ');
    });
    if (group.lives.length > 1) {
      // そのツアーの公演をまとめて選ぶ・外す
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'cl-all';
      all.addEventListener('click', () => {
        const boxes = [...lives.querySelectorAll('.checkbox')];
        const on = !boxes.every(cb => cb.checked);
        boxes.forEach(cb => { cb.checked = on; });
        onChecklistChange();
      });
      lives.appendChild(all);
    }
    box.append(summary, lives);
    container.appendChild(box);
  });
  updateChecklistBadges();
}

// 各ツアーの行に、公演数（「9公演」）または選んだ数（「2/9」）を出す
function updateChecklistBadges() {
  document.querySelectorAll('.cl-group').forEach(group => {
    const boxes = [...group.querySelectorAll('.checkbox')];
    const n = boxes.filter(cb => cb.checked).length;
    const badge = group.querySelector('.cl-badge');
    badge.textContent = n ? `${n}/${boxes.length}` : `${boxes.length}公演`;
    badge.classList.toggle('on', n > 0);
    const all = group.querySelector('.cl-all');
    if (all) all.textContent = n === boxes.length ? '全部外す' : '全部選ぶ';
  });
}

function toggleChecklistGroups(open) {
  document.querySelectorAll('.cl-group').forEach(group => { group.open = open; });
}

function clearChecklist() {
  if (!sharedView && !confirm('このページで選んだ公演をすべて外します。よろしいですか？')) return;
  document.querySelectorAll('.checkbox:checked').forEach(cb => { cb.checked = false; });
  onChecklistChange();
}

// 選んだ公演の数と未回収の曲数を、結果欄の見出しとスマホ用の下のバーに出す
function showChecklistSummary(checked, missing) {
  const text = checked === 0 ? '公演を選ぶと、まだ聴いていない曲が出ます'
    : `${checked}公演を選択中 ・ 未回収 ${missing}曲`;
  document.querySelectorAll('.cl-summary').forEach(el => { el.textContent = text; });
  document.querySelectorAll('.cl-clear').forEach(el => { el.hidden = checked === 0; });
  document.querySelectorAll('.cl-copy').forEach(el => { el.hidden = checkedLives.size === 0; });
  showSharedBanner();
  updateChecklistBadges();
}

function checkMissingSongs() {
  const searchResults = document.getElementById('searchResults');
  const checkedIds = Array.from(document.querySelectorAll('.checkbox:checked')).map(cb => cb.id);
  if (checkedIds.length === 0) {
    searchResults.innerHTML = '';
    showChecklistSummary(0, 0);
    return;
  }
  if (!songData || !setlistData) {
    return;
  }
  const checkedLiveData = setlistData.filter(event => checkedIds.includes(event.id));
  const counted = new Set(checkedLiveData.flatMap(countedSongs));
  // ショート・メドレーだけ、オンラインだけで聴いた曲（未回収として数えるときに、印を付ける）
  const partialOnly = new Set(checkedLiveData.filter(live => !isOnline(live)).flatMap(live => liveSongs(live).partial));
  const onlineOnly = new Set(checkedLiveData.filter(isOnline).flatMap(live => {
    const { full, partial } = liveSongs(live);
    return full.concat(partial);
  }));
  const missingSongs = songData.map(song => song.title).filter(title => !counted.has(title));
  searchResults.innerHTML = '';
  const count = document.createElement('p');
  count.textContent = `未回収楽曲数: ${missingSongs.length}`;
  const list = document.createElement('ul');
  missingSongs.forEach(title => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = `sub/search.html?name=${encodeURIComponent(title)}`;
    link.textContent = title;
    item.appendChild(link);
    [[partialOnly, 'ショート・メドレーのみ'], [onlineOnly, 'オンラインのみ']].forEach(([set, text]) => {
      if (!set.has(title)) return;
      const tag = document.createElement('span');
      tag.className = 'partial-tag';
      tag.textContent = text;
      item.appendChild(tag);
    });
    list.appendChild(item);
  });
  searchResults.append(count, list);
  showChecklistSummary(checkedIds.length, missingSongs.length);
}

// artist: 対象のアーティスト名（checklist.json のキーと song.json の artist）
async function initChecklistPage(artist) {
  const [songs, setlists, checklist] = await Promise.all(
    [fetchJSON('song.json'), fetchJSON('setlist.json'), fetchJSON('checklist.json')]);
  renderChecklist(document.getElementById('checklist'), checklist[artist] || []);
  setSongRules(songs);
  songData = songs.filter(song => song.artist === artist && isCountedSong(song));
  setlistData = setlists;
  initCheckedLives(checklist);
  document.querySelectorAll('.cl-partial-toggle').forEach(cb => { cb.checked = countPartial; });
  applyCheckedLives();
}

// ---- 自分の記録（record.html） ----
// 未回収チェックで選んだ公演から、行った公演の数・回収率・よく聴いた曲・いつ回収したかを出す。
// 曲は楽曲一覧（song.json）の曲だけを数える（カバー曲は数えず、別バージョンは元の曲として数える）。

const RECORD_ARTISTS = [['小倉唯', '唯ソロ', 'var(--yui)'], ['石原夏織', '夏織ソロ', 'var(--kaori)'], ['ゆいかおり', 'ゆいかおり', 'var(--yuikaori)']];

// 「2026年8月30日」→「2026/8/30」
function shortDate(date) {
  return date.replace('年', '/').replace('月', '/').replace('日', '');
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([key, value]) => {
    if (key === 'style') node.style.cssText = value; else node[key] = value;
  });
  node.append(...children.filter(c => c !== null && c !== undefined));
  return node;
}

function songLink(title, prefix = '') {
  return el('a', { href: `${prefix}sub/search.html?name=${encodeURIComponent(title)}` }, title);
}

function renderRecord() {
  const box = document.getElementById('record');
  box.innerHTML = '';
  showSharedBanner();
  document.querySelectorAll('.cl-copy').forEach(b => { b.hidden = checkedLives.size === 0; });
  const lives = setlistData.filter(live => checkedLives.has(live.id)).sort((a, b) => a.id.localeCompare(b.id));
  if (lives.length === 0) {
    box.append(el('p', { className: 'rec-empty' }, 'まだ公演を選んでいません。未回収チェック（',
      el('a', { href: 'my.html' }, '唯ソロ'), '・', el('a', { href: 'my_c.html' }, '夏織ソロ'), '・',
      el('a', { href: 'my_f.html' }, 'ゆいかおり'), '）で行った公演を選ぶと、ここにまとめが出ます。'));
    return;
  }
  const catalog = new Map(songData.map(song => [song.title, song.artist]));
  const heard = new Map();   // 曲名 → 聴いた回数
  const firstNew = new Map(); // 公演 ID → その公演で初めて聴いた曲
  lives.forEach(live => {
    const fresh = [];
    countedSongs(live).forEach(title => {
      if (!catalog.has(title)) return;
      if (!heard.has(title) && !fresh.includes(title)) fresh.push(title);
      heard.set(title, (heard.get(title) || 0) + 1);
    });
    firstNew.set(live.id, fresh);
  });
  const total = [...heard.values()].reduce((a, b) => a + b, 0);
  const first = lives[0], last = lives[lives.length - 1];

  const kpi = (label, value, note) => el('div', { className: 'kpi' }, el('span', {}, label), el('b', {}, value), el('span', {}, note));
  box.append(el('div', { className: 'kpis' },
    kpi('行った公演', String(lives.length), `${shortDate(first.date)} から`),
    kpi('聴いた曲（のべ）', String(total), '同じ曲も回数分数える'),
    kpi('聴いた曲（種類）', String(heard.size), `楽曲一覧の ${catalog.size} 曲のうち`),
    kpi('最後に行った公演', shortDate(last.date), last.LIVEtitle)));

  const rate = el('div', { className: 'rec-card' }, el('h2', {}, '回収率'));
  RECORD_ARTISTS.forEach(([artist, label, color]) => {
    const songs = songData.filter(song => song.artist === artist);
    const n = songs.filter(song => heard.has(song.title)).length;
    const pct = songs.length ? Math.round(n / songs.length * 100) : 0;
    rate.append(el('div', { className: 'rec-bar' }, el('span', { className: 'nm' }, label),
      el('span', { className: 'tr' }, el('i', { style: `width:${pct}%;background:${color}` })),
      el('span', { className: 'v' }, `${n} / ${songs.length}曲（${pct}%）`)));
  });

  const years = el('div', { className: 'rec-years' });
  const byYear = new Map();
  lives.forEach(live => { const y = live.id.slice(0, 4); byYear.set(y, (byYear.get(y) || 0) + 1); });
  const max = Math.max(...byYear.values());
  for (let y = +first.id.slice(0, 4); y <= +last.id.slice(0, 4); y++) {
    const n = byYear.get(String(y)) || 0;
    years.append(el('div', {}, el('i', { style: `height:${n / max * 90}px` }), el('span', {}, String(y)), el('span', {}, String(n))));
  }

  const ranking = [...heard.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).slice(0, 10);
  const rank = el('ol', { className: 'rec-rank' });
  ranking.forEach(([title, n]) => rank.append(el('li', {}, songLink(title), el('span', {}, `${n}回`))));

  box.append(el('div', { className: 'rec-grid' },
    el('div', {}, rate, el('div', { className: 'rec-card' }, el('h2', {}, '年ごとの公演数'), years)),
    el('div', { className: 'rec-card' }, el('h2', {}, 'よく聴いた曲'), rank)));

  // 行った公演と、その公演で初めて聴いた曲（いつ回収したか）。新しい順に並べる。
  const list = el('ol', { className: 'rec-lives' });
  [...lives].reverse().forEach(live => {
    const fresh = firstNew.get(live.id);
    const songs = el('div', { className: 'rec-new' });
    if (isOnline(live)) {
      songs.append('オンラインの公演なので、聴いた曲には数えません');
    } else if (fresh.length) {
      songs.append(el('b', {}, `初めて聴いた曲 ${fresh.length}曲：`));
      fresh.forEach((title, i) => { if (i) songs.append('、'); songs.append(songLink(title)); });
    } else {
      songs.append('初めて聴いた曲はなし');
    }
    list.append(el('li', {},
      el('div', { className: 'rec-live' }, el('span', { className: 'date' }, shortDate(live.date)),
        el('a', { href: `sub/setlist.html?id=${live.id}` }, live.LIVEtitle),
        isOnline(live) ? el('span', { className: 'rec-online' }, 'オンライン') : null),
      el('div', { className: 'venue' }, live.venue || ''), songs));
  });
  box.append(el('div', { className: 'rec-card' }, el('h2', {}, `行った公演と、初めて聴いた曲（${lives.length}公演）`), list));
}

async function initRecordPage() {
  const [songs, setlists, checklist] = await Promise.all(
    [fetchJSON('song.json'), fetchJSON('setlist.json'), fetchJSON('checklist.json')]);
  setSongRules(songs);
  songData = songs.filter(isCountedSong);
  setlistData = setlists;
  refreshLives = renderRecord;
  initCheckedLives(checklist);
  document.querySelectorAll('.cl-partial-toggle').forEach(cb => { cb.checked = countPartial; });
  renderRecord();
}
