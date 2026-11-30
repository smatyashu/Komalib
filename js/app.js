import * as A from './anilist.js';
import * as D from './db.js';
import * as CH from './chapters.js';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeImg = (u) => (/^(https?:\/\/|data:image\/(jpeg|png|webp|gif);base64,)/i.test(u || '') ? u : '');
const STATUS = { reading: 'Reading', completed: 'Completed', planning: 'Plan to read', on_hold: 'On hold', dropped: 'Dropped' };

const S = { user: null, profile: null, list: new Map(), token: 0 };
// AniList has no chapter total for ongoing series, so chapters read is capped at this instead.
const UNKNOWN_MAX = 2000;

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 3200);
}

/* ---------- modal ---------- */
function openModal(html, onMount) {
  const m = $('#modal');
  m.innerHTML = `<div class="sheet glass" role="dialog" aria-modal="true">${html}</div>`;
  m.hidden = false;
  document.body.style.overflow = 'hidden';
  onMount?.(m);
  m.querySelector('input,select,textarea,button')?.focus();
}
function closeModal() {
  const m = $('#modal');
  m.hidden = true;
  m.innerHTML = '';
  document.body.style.overflow = '';
}
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden && !document.querySelector('.cropper')) closeModal(); });

/* ---------- avatar / images ---------- */
function avatarEl(p, cls = 'm', extra = '') {
  const src = safeImg(p?.avatar);
  const letter = esc((p?.displayName || p?.username || '?').trim()[0]?.toUpperCase() || '?');
  return src
    ? `<img class="avatar ${cls} ${extra}" src="${esc(src)}" alt="">`
    : `<div class="avatar ${cls} ${extra}">${letter}</div>`;
}

/**
 * Drag-and-zoom cropper. Shows the picked image in a w:h frame (circle guide when `round`),
 * lets the user move and zoom it, and resolves with { url, state } (a JPEG data URL and the
 * position to restore next time), or null if cancelled. Throws if the file isn't a readable image.
 */
async function openCropper(file, { w, h, round = false, label = 'photo', maxChars = 450000, state = null }) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('Could not read that image. Try a JPG, PNG or WebP.'); }

  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'cropper';
    root.innerHTML = `
      <div class="sheet glass crop-sheet" role="dialog" aria-modal="true" aria-label="Adjust ${label}">
        <h2>Adjust ${label}</h2>
        <p class="sub">Drag the image to choose what shows. Scroll, pinch or use the slider to zoom.</p>
        <div class="crop-view ${round ? 'round' : 'rect'}" tabindex="0" aria-label="Crop area. Arrow keys move the image, plus and minus zoom."><canvas></canvas></div>
        <div class="range-row crop-zoom"><span aria-hidden="true">−</span><input type="range" min="1" max="5" step="0.01" value="1" aria-label="Zoom"><span aria-hidden="true">+</span></div>
        <div class="foot-actions"><button type="button" class="btn ghost" data-crop="cancel">Cancel</button><button type="button" class="btn primary" data-crop="ok">Apply</button></div>
      </div>`;
    document.body.append(root);

    const view = $('.crop-view', root), canvas = $('canvas', root), zoomEl = $('input[type=range]', root);
    const avail = Math.max(160, Math.min(720 - 52, window.innerWidth - 40 - 52));
    const VW = round ? Math.min(340, avail) : avail;
    const VH = Math.round((VW * h) / w);
    view.style.width = VW + 'px';
    view.style.height = VH + 'px';
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(VW * dpr);
    canvas.height = Math.round(VH * dpr);
    const ctx = canvas.getContext('2d');

    // View state: zoom z (1 = image just covers the frame) and (cx, cy) = the image point at the frame's centre.
    const minS = Math.max(VW / bmp.width, VH / bmp.height);
    let z = Math.min(5, Math.max(1, state?.z || 1));
    let cx = (state?.fx ?? 0.5) * bmp.width;
    let cy = (state?.fy ?? 0.5) * bmp.height;
    const s = () => minS * z;
    const clamp = () => {
      const hw = VW / s() / 2, hh = VH / s() / 2;
      cx = Math.min(bmp.width - hw, Math.max(hw, cx));
      cy = Math.min(bmp.height - hh, Math.max(hh, cy));
    };
    const paintTo = (c, cw, ch) => {
      const g = c.getContext('2d');
      const sw = VW / s(), sh = VH / s();
      g.fillStyle = '#111';
      g.fillRect(0, 0, cw, ch);
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, cx - sw / 2, cy - sh / 2, sw, sh, 0, 0, cw, ch);
    };
    let raf = 0;
    const redraw = () => { clamp(); if (!raf) raf = requestAnimationFrame(() => { raf = 0; paintTo(canvas, canvas.width, canvas.height); }); };
    const setZoom = (v) => { z = Math.min(5, Math.max(1, v)); zoomEl.value = z; redraw(); };
    zoomEl.value = z;
    clamp();
    paintTo(canvas, canvas.width, canvas.height);

    // Drag to move; two fingers to pinch-zoom.
    const ptrs = new Map();
    let pinch = 0;
    const dist = () => { const [a, b] = [...ptrs.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    view.addEventListener('pointerdown', (e) => {
      view.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      view.classList.add('grabbing');
      if (ptrs.size === 2) pinch = dist();
    });
    view.addEventListener('pointermove', (e) => {
      const p = ptrs.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (ptrs.size === 2) { const d = dist(); if (pinch) setZoom((z * d) / pinch); pinch = d; }
      else { cx -= dx / s(); cy -= dy / s(); redraw(); }
    });
    const release = (e) => { ptrs.delete(e.pointerId); pinch = 0; if (!ptrs.size) view.classList.remove('grabbing'); };
    view.addEventListener('pointerup', release);
    view.addEventListener('pointercancel', release);
    view.addEventListener('wheel', (e) => { e.preventDefault(); setZoom(z * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    zoomEl.addEventListener('input', () => { z = +zoomEl.value; redraw(); });
    view.addEventListener('keydown', (e) => {
      const step = 24 / s();
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (mv) { e.preventDefault(); cx += mv[0]; cy += mv[1]; redraw(); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); setZoom(z * 1.1); }
      else if (e.key === '-') { e.preventDefault(); setZoom(z / 1.1); }
    });

    const render = () => {
      clamp();
      const out = document.createElement('canvas');
      out.width = w; out.height = h;
      paintTo(out, w, h);
      let q = 0.86, url = out.toDataURL('image/jpeg', q);
      while (url.length > maxChars && q > 0.45) { q -= 0.1; url = out.toDataURL('image/jpeg', q); } // keep the profile document small
      return { url, state: { z, fx: cx / bmp.width, fy: cy / bmp.height } };
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(null); } };
    const finish = (val) => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
      root.remove();
      bmp.close?.();
      resolve(val);
    };
    document.addEventListener('keydown', onKey);
    root.addEventListener('mousedown', (e) => { if (e.target === root) finish(null); });
    $('[data-crop=cancel]', root).addEventListener('click', () => finish(null));
    $('[data-crop=ok]', root).addEventListener('click', () => finish(render()));
    view.focus();
  });
}

/* ---------- formatting ---------- */
const fmtScore = (n) => (n ? (n / 10).toFixed(1) : '–');
const joinedOn = (ts) => (ts?.toDate ? ts.toDate().toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : '');

function card(m) {
  const mine = S.list.get(m.id);
  return `<a class="card" href="#/media/${m.id}">
    <div class="cover" style="--c:${esc(m.coverImage?.color || '#3a3a6a')}">
      <img loading="lazy" src="${esc(m.coverImage?.large)}" alt="">
      ${m.averageScore ? `<span class="tag">🟅 ${fmtScore(m.averageScore)}</span>` : ''}
      ${mine ? `<span class="mine">${esc(STATUS[mine.status])}</span>` : ''}
    </div>
    <div class="ctitle">${esc(A.title(m))}</div>
    <div class="csub">${A.typeLabel(m)}${m.startDate?.year ? ' · ' + m.startDate.year : ''}</div>
  </a>`;
}
const skeletons = (n = 8) => Array.from({ length: n }, () => '<div class="skel"></div>').join('');

/* ---------- nav ---------- */
function renderNav() {
  const box = $('#nav-user');
  if (!D.configured) { box.innerHTML = '<button class="btn primary" data-act="open-auth">Sign in</button>'; return; }
  if (!S.user) { box.innerHTML = '<button class="btn primary" data-act="open-auth">Sign in</button>'; return; }
  if (!S.profile) { box.innerHTML = '<button class="btn primary" data-act="setup-profile">Finish setup</button><button class="btn ghost" data-act="logout">Log out</button>'; return; }
  box.innerHTML = `<a class="me" href="#/u/${esc(S.profile.username)}" aria-label="My profile">${avatarEl(S.profile, 's')}<span class="me-name">${esc(S.profile.displayName)}</span></a>
    <button class="btn ghost sm nav-logout" data-act="logout">Log out</button>`;
}

/* ---------- router ---------- */
async function route() {
  const tok = ++S.token;
  const [path, qs = ''] = (location.hash.slice(1) || '/').split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(qs);
  window.scrollTo({ top: 0 });
  document.title = 'KOMA · Track Your Comics';
  try {
    if (!parts.length) await viewHome(tok);
    else if (parts[0] === 'browse') await viewBrowse(tok, params);
    else if (parts[0] === 'media' && parts[1]) await viewMedia(tok, parts[1]);
    else if (parts[0] === 'u' && parts[1]) await viewProfile(tok, decodeURIComponent(parts[1]), params.get('tab'));
    else app.innerHTML = '<div class="empty"><h2>Page not found</h2><p><a class="btn" href="#/">Go home</a></p></div>';
  } catch (err) {
    if (tok !== S.token) return;
    console.error(err);
    app.innerHTML = `<div class="empty glass panel"><h2>Something went wrong</h2><p>${esc(err.message)}</p><button class="btn" onclick="location.reload()">Reload</button></div>`;
  }
}
window.addEventListener('hashchange', route);

$('#nav-search').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = new FormData(e.target).get('q').toString().trim();
  location.hash = q ? `#/browse?q=${encodeURIComponent(q)}` : '#/browse';
});

/* ---------- Home ---------- */
async function viewHome(tok) {
  const rail = (id, t, link) => `<section class="section"><div class="section-head"><h2>${t}</h2><a href="${link}">See all →</a></div><div class="rail" id="${id}">${skeletons(8)}</div></section>`;
  app.innerHTML = `
    <section class="hero glass">
      <h1>Track every <em>chapter</em> you fall for.</h1>
      <p>Rate and review manga, manhwa and manhua, then show off your taste on a profile that's all yours.</p>
      <div class="actions">
        ${S.profile ? `<a class="btn primary" href="#/u/${esc(S.profile.username)}">Open my profile</a>` : '<button class="btn primary" data-act="open-auth">Create your profile</button>'}
        <a class="btn" href="#/browse">Browse series</a>
      </div>
    </section>
    ${rail('r-manga', 'Trending manga', '#/browse?type=manga')}
    ${rail('r-manhwa', 'Trending manhwa', '#/browse?type=manhwa')}
    ${rail('r-manhua', 'Popular manhua', '#/browse?type=manhua&sort=POPULARITY_DESC')}
    <section class="section" id="people-sec" hidden><div class="section-head"><h2>New members</h2></div><div class="people" id="people"></div></section>`;

  const fill = (id, p) => p.then((r) => {
    if (tok !== S.token) return;
    $('#' + id).innerHTML = r.media.map(card).join('');
  }).catch((e) => { if (tok === S.token) $('#' + id).innerHTML = `<p class="hint">${esc(e.message)}</p>`; });

  fill('r-manga', A.browse({ type: 'manga', sort: 'TRENDING_DESC', perPage: 14 }));
  fill('r-manhwa', A.browse({ type: 'manhwa', sort: 'TRENDING_DESC', perPage: 14 }));
  fill('r-manhua', A.browse({ type: 'manhua', sort: 'POPULARITY_DESC', perPage: 14 }));

  D.recentUsers(8).then((users) => {
    if (tok !== S.token || !users.length) return;
    $('#people-sec').hidden = false;
    $('#people').innerHTML = users.filter((u) => u.username).map((u) => `
      <a class="person glass" href="#/u/${esc(u.username)}">${avatarEl(u, 'm')}<div><b>${esc(u.displayName)}</b><small>@${esc(u.username)}</small></div></a>`).join('');
  }).catch(() => {});
}

/* ---------- Browse ---------- */
async function viewBrowse(tok, params) {
  const q = params.get('q') || '', type = params.get('type') || 'all', genre = params.get('genre') || '';
  const sort = params.get('sort') || (q ? '' : 'TRENDING_DESC');
  app.innerHTML = `
    <form class="filters glass" id="filters">
      <div class="chips">${Object.entries(A.TYPES).map(([k, v]) => `<button type="button" class="chip ${k === type ? 'on' : ''}" data-type="${k}">${v}</button>`).join('')}</div>
      <div class="row">
        <div class="field" style="margin:0"><label>Search</label><input name="q" value="${esc(q)}" placeholder="Title…"></div>
        <div class="field" style="margin:0"><label>Genre</label><select name="genre"><option value="">Any genre</option>${A.GENRES.map((g) => `<option ${g === genre ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></div>
        <div class="field" style="margin:0"><label>Sort</label><select name="sort">${q ? `<option value="" ${!sort ? 'selected' : ''}>Best match</option>` : ''}${Object.entries(A.SORTS).map(([k, v]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      </div>
    </form>
    <div class="grid" id="grid">${skeletons(12)}</div>
    <div class="more" id="more" hidden><button class="btn" id="more-btn">Load more</button></div>`;

  const go = (over = {}) => {
    const f = new FormData($('#filters'));
    const next = { q: f.get('q').trim(), genre: f.get('genre'), sort: f.get('sort'), type, ...over };
    const p = new URLSearchParams();
    Object.entries(next).forEach(([k, v]) => { if (v && !(k === 'type' && v === 'all')) p.set(k, v); });
    location.hash = '#/browse' + (p.toString() ? '?' + p : '');
  };
  $('#filters').addEventListener('submit', (e) => { e.preventDefault(); go(); });
  $('#filters').addEventListener('change', () => go());
  $('#filters').addEventListener('click', (e) => { const c = e.target.closest('[data-type]'); if (c) go({ type: c.dataset.type }); });

  let page = 1;
  const load = async () => {
    const r = await A.browse({ search: q, type, genre, sort, page, perPage: 24 });
    if (tok !== S.token) return;
    const grid = $('#grid');
    if (page === 1) grid.innerHTML = '';
    if (page === 1 && !r.media.length) grid.innerHTML = '<div class="empty" style="grid-column:1/-1">Nothing found. Try another search.</div>';
    grid.insertAdjacentHTML('beforeend', r.media.map(card).join(''));
    $('#more').hidden = !r.pageInfo.hasNextPage;
  };
  $('#more-btn').addEventListener('click', async (e) => {
    e.target.disabled = true; page++;
    try { await load(); } catch (err) { toast(err.message); page--; }
    e.target.disabled = false;
  });
  await load();
}

/* ---------- Media page ---------- */
let currentMedia = null;

function entryFromMedia(m) {
  // chaptersFinal: AniList knows the real total (finished series). Otherwise the total comes from MangaDex and can grow.
  return { mediaId: m.id, title: A.title(m), cover: m.coverImage?.large || '', type: A.typeLabel(m), chapters: m.chapters || m.mdChapters || 0, chaptersFinal: !!m.chapters };
}

async function viewMedia(tok, id) {
  app.innerHTML = '<div class="media-hero glass" style="height:420px"></div>';
  const m = await A.getMedia(id);
  if (tok !== S.token) return;
  if (!m) throw new Error('Series not found.');
  currentMedia = m;
  const mine = S.list.get(m.id);
  const color = esc(m.coverImage?.color || '#3a3a6a');
  const tags = (m.tags || []).filter((t) => !t.isMediaSpoiler).slice(0, 8);
  const staff = (m.staff?.edges || []).map((e) => `${esc(e.node.name.full)} <span class="hint">(${esc(e.role)})</span>`).join(' · ');
  const chars = m.characters?.nodes || [];
  const recs = (m.recommendations?.nodes || []).map((n) => n.mediaRecommendation).filter(Boolean);

  app.innerHTML = `
    <section class="media-hero glass" style="--c:${color}">
      <div class="media-banner" ${safeImg(m.bannerImage) ? `style="background-image:url('${esc(m.bannerImage)}')"` : ''}></div>
      <div class="media-body">
        <div class="cover" style="--c:${color}"><img src="${esc(m.coverImage?.extraLarge || m.coverImage?.large)}" alt=""></div>
        <div class="media-info">
          <h1>${esc(A.title(m))}</h1>
          ${m.title.romaji && m.title.english && m.title.romaji !== m.title.english ? `<div class="hint">${esc(m.title.romaji)}</div>` : ''}
          <div class="meta">
            <span class="pill">${A.typeLabel(m)}</span>
            ${m.status ? `<span class="pill">${esc(m.status.replace(/_/g, ' ').toLowerCase())}</span>` : ''}
            ${m.startDate?.year ? `<span class="pill">${m.startDate.year}</span>` : ''}
            ${m.chapters ? `<span class="pill">${m.chapters} ch</span>` : '<span class="pill" id="ch-pill" hidden></span>'}
            ${m.volumes ? `<span class="pill">${m.volumes} vol</span>` : ''}
          </div>
          <div class="score-big">🟅 ${fmtScore(m.averageScore)} <small>AniList average</small></div>
          <div class="meta" style="margin-top:14px">${(m.genres || []).map((g) => `<a class="chip" href="#/browse?genre=${encodeURIComponent(g)}">${esc(g)}</a>`).join('')}</div>
          <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
            <button class="btn primary" data-act="edit-current">${mine ? `✎ ${esc(STATUS[mine.status])}${mine.score ? ' · 🟅 ' + mine.score : ''}` : '+ Add to my list'}</button>
            ${mine?.favorite ? '<span class="heart">♥ Favourite</span>' : ''}
          </div>
        </div>
      </div>
    </section>
    <div class="cols">
      <section class="panel glass"><h3>Synopsis</h3><p class="desc">${esc(A.cleanDescription(m.description)) || 'No synopsis available.'}</p>
        ${staff ? `<p class="hint" style="margin-top:14px">${staff}</p>` : ''}
        ${tags.length ? `<div class="meta" style="margin-top:10px">${tags.map((t) => `<span class="pill">${esc(t.name)}</span>`).join('')}</div>` : ''}
      </section>
      ${chars.length ? `<section class="panel glass"><h3>Characters</h3><div class="chars">${chars.map((c) => `<div class="char"><img loading="lazy" src="${esc(c.image?.medium)}" alt="">${esc(c.name.full)}</div>`).join('')}</div></section>` : ''}
      ${recs.length ? `<section class="section"><div class="section-head"><h2>If you liked this</h2></div><div class="rail">${recs.map(card2).join('')}</div></section>` : ''}
    </div>`;

  // Ongoing series have no chapter total on AniList: fetch the latest chapter number from MangaDex.
  if (!m.chapters) {
    CH.getChapterTotal(m.id, [m.title.english, m.title.romaji]).then((n) => {
      if (!n || tok !== S.token) return;
      m.mdChapters = n;
      const pill = $('#ch-pill');
      if (pill) { pill.textContent = `${n} ch`; pill.hidden = false; }
    });
  }
}
const card2 = (m) => card({ ...m, startDate: null });

/* ---------- Entry editor ---------- */
function openEntryModal(base, existing) {
  if (!D.configured) return toast('Accounts are not configured yet. See the README.');
  if (!S.user) return openAuth();
  if (!S.profile) return openProfileSetup();
  const e = { status: 'reading', score: 0, progress: 0, favorite: false, review: '', ...existing };
  // Chapters read can never exceed the series' total. The total comes from AniList, or MangaDex for ongoing series.
  let maxCh = base.chapters > 0 ? base.chapters : UNKNOWN_MAX;
  const hintText = () => (base.chapters > 0 ? `Max ${base.chapters}` : `Total unknown (max ${UNKNOWN_MAX})`);
  const subText = () => `${base.type || ''}${base.chapters ? ' · ' + base.chapters + ' chapters' : ''}`;
  e.progress = Math.min(Math.max(0, Math.floor(+e.progress || 0)), maxCh);
  openModal(`
    <h2>${esc(base.title)}</h2>
    <p class="sub" id="ch-sub">${esc(subText())}</p>
    <form id="entry-form">
      <div class="row">
        <div class="field"><label>Status</label><select name="status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === e.status ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="field"><label>Chapters read</label><input type="number" name="progress" min="0" max="${maxCh}" step="1" value="${e.progress}"><span class="hint" id="ch-hint">${esc(hintText())}</span></div>
      </div>
      <div class="field"><label>Your rating</label>
        <div class="range-row"><input type="range" name="score" min="0" max="10" step="1" value="${e.score}"><output>${e.score ? e.score + ' / 10' : 'Unrated'}</output></div>
      </div>
      <div class="field"><label>Review <span class="hint">(optional)</span></label><textarea name="review" maxlength="2000" placeholder="What did you think?">${esc(e.review)}</textarea></div>
      <label style="display:flex;gap:10px;align-items:center;margin-bottom:16px;cursor:pointer"><input type="checkbox" name="favorite" ${e.favorite ? 'checked' : ''}> <span>♥ Add to my favourites</span></label>
      <div class="err" id="entry-err"></div>
      <div class="foot-actions">
        ${existing ? '<button type="button" class="btn danger" data-act="remove-entry">Remove</button>' : ''}
        <button type="button" class="btn ghost" data-act="close-modal">Cancel</button>
        <button class="btn primary" type="submit">Save</button>
      </div>
    </form>`, (m) => {
    const form = $('#entry-form', m);
    const out = $('output', m);
    form.score.addEventListener('input', () => { out.textContent = +form.score.value ? form.score.value + ' / 10' : 'Unrated'; });
    const clampProgress = () => {
      let v = Math.floor(+form.progress.value);
      if (Number.isNaN(v)) return;
      if (v > maxCh) form.progress.value = maxCh;
      else if (v < 0) form.progress.value = 0;
    };
    form.progress.addEventListener('input', clampProgress);
    form.progress.addEventListener('change', clampProgress);

    // Not final on AniList (ongoing): look up the latest chapter on MangaDex and tighten the cap when it arrives.
    if (!base.chaptersFinal) {
      $('#ch-hint', m).textContent = 'Checking latest chapter…';
      CH.getChapterTotal(base.mediaId, [base.title]).then((n) => {
        const hint = $('#ch-hint', m);
        if (!hint || !m.contains(form)) return; // modal was closed meanwhile
        if (n) {
          base.chapters = n; maxCh = n;
          form.progress.max = n;
          if (+form.progress.value > n) form.progress.value = n;
          $('#ch-sub', m).textContent = subText();
        }
        hint.textContent = hintText();
      });
    }
    form.status.addEventListener('change', () => {
      if (form.status.value === 'completed' && base.chapters && !+form.progress.value) form.progress.value = base.chapters;
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      const entry = {
        mediaId: base.mediaId, title: base.title, cover: base.cover || '', type: base.type || '', chapters: base.chapters || 0, chaptersFinal: !!base.chaptersFinal,
        status: form.status.value, score: +form.score.value, progress: Math.min(maxCh, Math.max(0, Math.floor(+form.progress.value || 0))),
        favorite: form.favorite.checked, review: form.review.value.trim(),
      };
      try {
        await D.saveEntry(S.user.uid, entry);
        S.list.set(entry.mediaId, { ...entry, updatedAt: Date.now() });
        closeModal(); toast('Saved'); route();
      } catch (err) { $('#entry-err', m).textContent = err.message; btn.disabled = false; }
    });
    m.querySelector('[data-act=remove-entry]')?.addEventListener('click', async () => {
      if (!confirm('Remove this from your list?')) return;
      try { await D.removeEntry(S.user.uid, base.mediaId); S.list.delete(base.mediaId); closeModal(); toast('Removed'); route(); }
      catch (err) { $('#entry-err', m).textContent = err.message; }
    });
  });
}

/* ---------- Profile ---------- */
async function viewProfile(tok, username, tab = 'overview') {
  if (!D.configured) throw new Error('Accounts are not configured yet. See the README to connect Firebase.');
  app.innerHTML = '<div class="profile glass" style="height:420px"></div>';
  const p = await D.getProfileByUsername(username);
  if (tok !== S.token) return;
  if (!p) { app.innerHTML = `<div class="empty glass panel"><h2>@${esc(username)} doesn't exist</h2><p>Maybe the username changed.</p><a class="btn" href="#/">Home</a></div>`; return; }
  const entries = (await D.getList(p.uid)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (tok !== S.token) return;
  const isMe = S.user?.uid === p.uid;
  if (isMe) entries.forEach((e) => S.list.set(e.mediaId, e));

  const rated = entries.filter((e) => e.score > 0);
  const mean = rated.length ? (rated.reduce((s, e) => s + e.score, 0) / rated.length).toFixed(2) : '–';
  const clampCh = (e) => Math.min(e.progress || 0, e.chapters > 0 ? e.chapters : UNKNOWN_MAX);
  const chapters = entries.reduce((s, e) => s + clampCh(e), 0);
  const count = (s) => entries.filter((e) => e.status === s).length;
  const favs = entries.filter((e) => e.favorite);
  const reviews = entries.filter((e) => e.review);
  const bannerImg = safeImg(p.banner);

  document.title = `${p.displayName} (@${p.username}) · KOMA`;

  const tabs = [['overview', 'Overview'], ['list', 'List', entries.length], ['favorites', 'Favourites', favs.length], ['reviews', 'Reviews', reviews.length]];
  if (!tabs.some(([k]) => k === tab)) tab = 'overview';

  app.innerHTML = `
    <section class="profile glass">
      <div class="p-banner" ${bannerImg ? `style="background-image:url('${esc(bannerImg)}')"` : ''}></div>
      <div class="p-head">
        <div class="p-top">
          ${avatarEl(p, '', 'p-avatar')}
          <div class="p-actions">
            <button class="btn sm" data-act="copy-link">Share</button>
            ${isMe ? '<button class="btn primary sm" data-act="edit-profile">Edit profile</button>' : ''}
          </div>
        </div>
        <div class="p-name">${esc(p.displayName)} ${p.pronouns ? `<span class="pill">${esc(p.pronouns)}</span>` : ''}</div>
        <div class="p-handle">@${esc(p.username)}</div>
        ${p.bio ? `<p class="p-bio">${esc(p.bio)}</p>` : ''}
        <div class="p-meta">${p.createdAt ? `<span>📅 Joined ${esc(joinedOn(p.createdAt))}</span>` : ''}<span>📚 ${entries.length} series</span></div>
        <div class="stats">
          <div class="stat"><b>${count('reading')}</b><span>Reading</span></div>
          <div class="stat"><b>${count('completed')}</b><span>Completed</span></div>
          <div class="stat"><b>${count('planning')}</b><span>Plan to read</span></div>
          <div class="stat"><b>${mean}</b><span>Mean score</span></div>
          <div class="stat"><b>${chapters.toLocaleString()}</b><span>Chapters read</span></div>
        </div>
      </div>
    </section>
    <div class="tabs glass">${tabs.map(([k, v, n]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${v}${n != null ? `<span class="tab-n">${n}</span>` : ''}</button>`).join('')}</div>
    <div id="tab-body"></div>`;

  const entryRow = (e, showReview = false) => `
    <div class="entry glass">
      <a class="cover" href="#/media/${e.mediaId}"><img loading="lazy" src="${esc(safeImg(e.cover))}" alt=""></a>
      <div>
        <h4><a href="#/media/${e.mediaId}">${esc(e.title)}</a> ${e.favorite ? '<span class="heart">♥</span>' : ''}</h4>
        <div class="sub">
          <span class="s-${esc(e.status)}">${esc(STATUS[e.status] || e.status)}</span>
          ${e.score ? `<span class="star">🟅 ${e.score}/10</span>` : ''}
          <span>${esc(e.type)}</span>
          ${e.chapters ? `<span class="bar-progress" title="${clampCh(e)}/${e.chapters}"><i style="width:${Math.min(100, (clampCh(e) / e.chapters) * 100)}%"></i></span>` : ''}
          <span>${clampCh(e)}${e.chapters ? '/' + e.chapters : ''} ch</span>
        </div>
        ${showReview && e.review ? `<div class="rev">${esc(e.review)}</div>` : ''}
      </div>
      ${isMe ? `<div class="acts"><button class="btn sm" data-act="edit-entry" data-id="${e.mediaId}">Edit</button></div>` : ''}
    </div>`;

  const body = $('#tab-body');
  const empty = (t) => `<div class="empty glass panel">${t}</div>`;

  if (tab === 'overview') {
    const dist = Array.from({ length: 10 }, (_, i) => rated.filter((e) => e.score === 10 - i).length);
    const max = Math.max(1, ...dist);
    body.innerHTML = `<div class="cols">
      ${favs.length ? `<section class="section"><div class="section-head"><h2>Favourites</h2></div><div class="rail">${favs.slice(0, 12).map((e) => `
        <a class="card" href="#/media/${e.mediaId}"><div class="cover"><img src="${esc(safeImg(e.cover))}" alt=""><span class="tag">${e.score ? '🟅 ' + e.score : '♥'}</span></div><div class="ctitle">${esc(e.title)}</div></a>`).join('')}</div></section>` : ''}
      ${rated.length ? `<section class="panel glass"><h3>Rating distribution</h3><div class="dist">${dist.map((n, i) => `<div><span>${10 - i}</span><span class="bar"><i style="width:${(n / max) * 100}%"></i></span><span>${n}</span></div>`).join('')}</div></section>` : ''}
      <section class="section"><div class="section-head"><h2>Recently updated</h2></div>
        ${entries.length ? `<div class="list">${entries.slice(0, 5).map((e) => entryRow(e, true)).join('')}</div>` : empty(isMe ? 'Your list is empty. <a href="#/browse"><b>Find something to read →</b></a>' : 'Nothing here yet.')}
      </section></div>`;
  } else if (tab === 'list') {
    body.innerHTML = `<div class="chips" style="margin-bottom:16px" id="status-chips"><button class="chip on" data-st="">All</button>${Object.entries(STATUS).map(([k, v]) => `<button class="chip" data-st="${k}">${v} (${count(k)})</button>`).join('')}</div><div class="list" id="list-body"></div>`;
    const draw = (st) => {
      const rows = entries.filter((e) => !st || e.status === st);
      $('#list-body').innerHTML = rows.length ? rows.map((e) => entryRow(e, true)).join('') : empty('Nothing in this category.');
    };
    draw('');
    $('#status-chips').addEventListener('click', (ev) => {
      const c = ev.target.closest('[data-st]'); if (!c) return;
      document.querySelectorAll('#status-chips .chip').forEach((x) => x.classList.toggle('on', x === c));
      draw(c.dataset.st);
    });
  } else if (tab === 'favorites') {
    body.innerHTML = favs.length ? `<div class="grid">${favs.map((e) => `<a class="card" href="#/media/${e.mediaId}"><div class="cover"><img loading="lazy" src="${esc(safeImg(e.cover))}" alt=""><span class="tag">${e.score ? '🟅 ' + e.score : '♥'}</span></div><div class="ctitle">${esc(e.title)}</div><div class="csub">${esc(e.type)}</div></a>`).join('')}</div>` : empty('No favourites yet.');
  } else {
    body.innerHTML = reviews.length ? `<div class="list">${reviews.map((e) => entryRow(e, true)).join('')}</div>` : empty('No reviews yet.');
  }
  S.viewing = p;
  S.viewingEntries = entries;
}

/* ---------- Auth ---------- */
function openAuth(mode = 'signin') {
  if (!D.configured) return toast('Accounts are not configured yet. See the README.');
  const up = mode === 'signup';
  openModal(`
    <h2>${up ? 'Create your profile' : 'Welcome back'}</h2>
    <p class="sub">${up ? 'Takes 20 seconds. Pick a username people can find you by.' : 'Sign in to keep track of your list.'}</p>
    <button class="btn" style="width:100%;margin-bottom:16px" data-act="google">Continue with Google</button>
    <form id="auth-form">
      ${up ? `<div class="row"><div class="field"><label>Display name</label><input name="displayName" maxlength="40" required></div>
        <div class="field"><label>Username</label><input name="username" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" required placeholder="e.g. reader_01"></div></div>` : ''}
      <div class="field"><label>Email</label><input type="email" name="email" autocomplete="email" required></div>
      <div class="field"><label>Password</label><input type="password" name="password" minlength="6" autocomplete="${up ? 'new-password' : 'current-password'}" required></div>
      <div class="err" id="auth-err"></div>
      <button class="btn primary" style="width:100%" type="submit">${up ? 'Sign up' : 'Sign in'}</button>
    </form>
    <p class="hint" style="text-align:center;margin-top:16px">${up ? 'Have an account?' : 'New here?'} <a href="#" data-act="auth-switch" data-mode="${up ? 'signin' : 'signup'}" style="text-decoration:underline">${up ? 'Sign in' : 'Create an account'}</a></p>`, (m) => {
    $('#auth-form', m).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target, btn = f.querySelector('[type=submit]'), err = $('#auth-err', m);
      btn.disabled = true; err.textContent = '';
      try {
        if (up) {
          const username = f.username.value.trim().toLowerCase();
          if (!D.USERNAME_RE.test(username)) throw new Error('Username: 3-20 characters, letters, numbers or underscore.');
          if (!(await D.isUsernameFree(username))) throw new Error('That username is already taken.');
          S.signingUp = true;
          let cred;
          try {
            cred = await D.signUpEmail(f.email.value, f.password.value);
            S.user = cred.user;
            await D.saveProfile(cred.user.uid, { displayName: f.displayName.value.trim(), username, pronouns: '', bio: '', avatar: '', banner: '' });
            S.profile = await D.getProfile(cred.user.uid);
          } finally { S.signingUp = false; }
          renderNav(); route();
        } else await D.signInEmail(f.email.value, f.password.value);
        closeModal(); toast(up ? 'Welcome to 駒!' : 'Signed in');
      } catch (e) { err.textContent = friendlyAuthError(e); btn.disabled = false; }
    });
  });
}
function friendlyAuthError(e) {
  const c = e.code || '';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Try signing in.';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Wrong email or password.';
  if (c.includes('weak-password')) return 'Password must be at least 6 characters.';
  if (c.includes('popup-closed')) return 'Sign-in window was closed.';
  if (c.includes('too-many-requests')) return 'Too many attempts. Try again later.';
  return e.message;
}

/* ---------- Profile editor / first-time setup ---------- */
function openProfileSetup() { openProfileEditor(true); }

function openProfileEditor(setup = false) {
  const p = setup ? { displayName: S.user?.displayName || '', username: '', pronouns: '', bio: '', avatar: S.user?.photoURL || '', banner: '' } : S.profile;
  const draft = { avatar: p.avatar || '', banner: p.banner || '' };
  openModal(`
    <h2>${setup ? 'Finish your profile' : 'Edit profile'}</h2>
    <p class="sub">${setup ? 'Choose a username to get started.' : 'This is what people see on your page.'}</p>
    <form id="prof-form">
      <div class="field"><label>Banner</label>
        <div class="img-pick"><img id="prev-banner" class="wide-prev" alt="">
          <label class="btn sm">Upload<input type="file" accept="image/*" id="f-banner" hidden></label>
          <button type="button" class="btn sm" data-adjust="banner" hidden>Adjust</button>
          <button type="button" class="btn ghost sm" data-clear="banner">Remove</button></div></div>
      <div class="field"><label>Profile picture</label>
        <div class="img-pick"><img id="prev-avatar" style="border-radius:50%" alt="">
          <label class="btn sm">Upload<input type="file" accept="image/*" id="f-avatar" hidden></label>
          <button type="button" class="btn sm" data-adjust="avatar" hidden>Adjust</button>
          <button type="button" class="btn ghost sm" data-clear="avatar">Remove</button></div>
        <span class="hint">After choosing an image you can drag and zoom to pick the part that shows.</span></div>
      <div class="row">
        <div class="field"><label>Display name</label><input name="displayName" maxlength="40" required value="${esc(p.displayName)}"></div>
        <div class="field"><label>Username</label><input name="username" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" required value="${esc(p.username)}"></div>
      </div>
      <div class="field"><label>Pronouns</label><input name="pronouns" maxlength="24" placeholder="e.g. she/her, he/him, they/them" value="${esc(p.pronouns)}"></div>
      <div class="field"><label>Bio</label><textarea name="bio" maxlength="300" placeholder="Tell people what you read…">${esc(p.bio)}</textarea></div>
      <div class="err" id="prof-err"></div>
      <div class="foot-actions">${setup ? '' : '<button type="button" class="btn danger mobile-only" data-act="logout">Log out</button><button type="button" class="btn ghost" data-act="close-modal">Cancel</button>'}<button class="btn primary" type="submit">Save</button></div>
    </form>`, (m) => {
    // Crop settings per image. The banner is 4:1 to match how it is shown on the profile page.
    const SPEC = {
      avatar: { w: 320, h: 320, round: true, label: 'profile picture', maxChars: 250000 },
      banner: { w: 1600, h: 400, round: false, label: 'banner', maxChars: 450000 },
    };
    const originals = {}; // the file picked this session, so "Adjust" can re-crop it
    const states = {};    // last zoom/position per image
    const paint = () => {
      const pa = $('#prev-avatar', m), pb = $('#prev-banner', m);
      pa.src = safeImg(draft.avatar) || 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E';
      pb.src = safeImg(draft.banner) || 'data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27/%3E';
      m.querySelectorAll('[data-adjust]').forEach((b) => { b.hidden = !originals[b.dataset.adjust]; });
    };
    paint();
    const crop = async (key, file) => {
      $('#prof-err', m).textContent = '';
      try {
        const res = await openCropper(file, { ...SPEC[key], state: states[key] });
        if (!res) return; // cancelled: keep whatever was there before
        draft[key] = res.url;
        originals[key] = file;
        states[key] = res.state;
        paint();
      } catch (e) { $('#prof-err', m).textContent = e.message || 'Could not read that image.'; }
    };
    [['#f-avatar', 'avatar'], ['#f-banner', 'banner']].forEach(([id, key]) => $(id, m).addEventListener('change', (ev) => {
      const file = ev.target.files[0];
      ev.target.value = ''; // so choosing the same file again still fires
      if (file) { delete states[key]; crop(key, file); }
    }));
    m.querySelectorAll('[data-adjust]').forEach((b) => b.addEventListener('click', () => crop(b.dataset.adjust, originals[b.dataset.adjust])));
    m.querySelectorAll('[data-clear]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.clear;
      draft[k] = ''; delete originals[k]; delete states[k]; paint();
    }));
    $('#prof-form', m).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target, btn = f.querySelector('[type=submit]'), err = $('#prof-err', m);
      btn.disabled = true; err.textContent = '';
      try {
        const data = {
          displayName: f.displayName.value.trim(), username: f.username.value.trim().toLowerCase(),
          pronouns: f.pronouns.value.trim(), bio: f.bio.value.trim(), avatar: draft.avatar, banner: draft.banner,
        };
        await D.saveProfile(S.user.uid, data, S.profile?.username);
        S.profile = await D.getProfile(S.user.uid);
        renderNav(); closeModal(); toast('Profile saved');
        location.hash = `#/u/${S.profile.username}`;
        route();
      } catch (e) { err.textContent = e.message; btn.disabled = false; }
    });
  });
}

/* ---------- Click delegation ---------- */
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  if (act === 'auth-switch') { e.preventDefault(); openAuth(el.dataset.mode); }
  else if (act === 'open-auth') openAuth('signup');
  else if (act === 'close-modal') closeModal();
  else if (act === 'logout') { await D.logOut(); closeModal(); toast('Signed out'); }
  else if (act === 'google') {
    try { await D.signInGoogle(); closeModal(); } catch (err) { toast(friendlyAuthError(err)); }
  }
  else if (act === 'setup-profile') openProfileSetup();
  else if (act === 'edit-profile') openProfileEditor(false);
  else if (act === 'edit-current' && currentMedia) openEntryModal(entryFromMedia(currentMedia), S.list.get(currentMedia.id));
  else if (act === 'edit-entry') {
    const ex = S.list.get(Number(el.dataset.id)) || S.viewingEntries?.find((x) => x.mediaId === Number(el.dataset.id));
    if (ex) openEntryModal(ex, ex);
  }
  else if (act === 'copy-link') {
    try { await navigator.clipboard.writeText(location.href); toast('Link copied'); } catch { toast(location.href); }
  }
});

/* ---------- boot ---------- */
if (!D.configured) {
  if (D.sdkFailed) $('#banner-setup').textContent = 'Could not download the Firebase library (an ad/privacy blocker or network filter may be blocking gstatic.com, esm.sh and jsdelivr). Browsing works; accounts are off.';
  $('#banner-setup').hidden = false;
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]');
  if (t && S.viewing) location.hash = `#/u/${S.viewing.username}?tab=${t.dataset.tab}`;
});

D.onUser(async (u) => {
  if (S.signingUp) return; // the sign-up form finishes setting state itself
  S.user = u; S.profile = null; S.list = new Map();
  if (u) {
    try {
      S.profile = await D.getProfile(u.uid);
      (await D.getList(u.uid)).forEach((e) => S.list.set(e.mediaId, e));
    } catch (err) { console.error(err); toast('Could not load your profile: ' + err.message); }
  }
  renderNav();
  if (u && !S.profile) openProfileSetup();
  route();
});
if (!D.configured) { renderNav(); route(); }
