/* HomDeck 管理台：原生 JS，无框架、无外链。 */
(function () {
  'use strict';

  const state = { groups: [], items: [], icons: [], backgrounds: [], settings: {}, selected: null };

  /* ---------- 基础工具 ---------- */

  function csrf() {
    const hit = document.cookie.split('; ').find((c) => c.startsWith('hd_csrf='));
    return hit ? decodeURIComponent(hit.slice(8)) : '';
  }

  async function api(method, url, body) {
    const opt = { method, headers: { 'X-CSRF-Token': csrf() } };
    if (body instanceof FormData) {
      opt.body = body;
    } else if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    const res = await fetch(url, opt);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 状态码要带着走：批量上传遇到 429 需要自动退避重试，而不是直接判失败
      const err = new Error(data.error || data.detail || '请求失败(' + res.status + ')');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function iconNode(icon) {
    const span = el('span', 'ii');
    if (icon && icon.startsWith('/')) {
      const img = el('img');
      img.src = icon;
      img.alt = '';
      span.appendChild(img);
    } else {
      span.textContent = icon || '🔗';
    }
    return span;
  }

  /* ---------- 加载 ---------- */

  async function load() {
    const data = await api('GET', '/api/admin/overview');
    state.groups = data.groups;
    state.items = data.items;
    state.icons = data.icons;
    state.backgrounds = data.backgrounds || [];
    state.settings = data.settings;
    if (state.selected === null && state.groups.length) state.selected = state.groups[0].id;
    renderGroups();
    renderItems();
    renderIcons();
    renderBackground();
    fillSettings();
    fillWallpaper();
    renderEngines();
    renderAudit(data.audit);
    syncBadges();
  }

  /* ---------- 分组 ---------- */

  function renderGroups() {
    const ul = document.getElementById('group-list');
    ul.innerHTML = '';
    const counts = {};
    state.items.forEach((it) => {
      counts[it.group_id] = (counts[it.group_id] || 0) + 1;
    });
    state.groups.forEach((g, idx) => {
      const li = el('li');
      li.draggable = true;
      li.dataset.gid = String(g.id);
      li.dataset.idx = String(idx);
      if (g.id === state.selected) li.classList.add('active');
      li.appendChild(el('span', 'gdrag', '⠿'));
      li.appendChild(el('span', 'gname', (g.icon ? g.icon + ' ' : '') + g.name));
      li.appendChild(el('span', 'gcount', String(counts[g.id] || 0)));
      const ops = el('span', 'gops');
      const up = el('button', 'icon-btn', '↑');
      up.type = 'button';
      up.title = '上移';
      up.addEventListener('click', (e) => { e.stopPropagation(); moveGroup(idx, -1); });
      const down = el('button', 'icon-btn', '↓');
      down.type = 'button';
      down.title = '下移';
      down.addEventListener('click', (e) => { e.stopPropagation(); moveGroup(idx, 1); });
      const ren = el('button', 'icon-btn', '✎');
      ren.type = 'button';
      ren.title = '改名';
      ren.addEventListener('click', (e) => { e.stopPropagation(); renameGroup(g); });
      const del = el('button', 'icon-btn', '✕');
      del.type = 'button';
      del.title = '删除';
      del.addEventListener('click', (e) => { e.stopPropagation(); removeGroup(g); });
      [up, down, ren, del].forEach((b) => ops.appendChild(b));
      li.appendChild(ops);
      li.addEventListener('click', () => { state.selected = g.id; renderGroups(); renderItems(); });
      ul.appendChild(li);
    });
    if (!state.groups.length) ul.appendChild(el('li', 'dim', '还没有分组'));
  }

  async function moveGroup(idx, delta) {
    const target = idx + delta;
    if (target < 0 || target >= state.groups.length) return;
    const ids = state.groups.map((g) => g.id);
    [ids[idx], ids[target]] = [ids[target], ids[idx]];
    await api('POST', '/api/admin/groups/reorder', { ids });
    await load();
  }

  async function renameGroup(g) {
    const name = prompt('分组名称', g.name);
    if (name === null || !name.trim()) return;
    const icon = prompt('分组图标（emoji，可留空）', g.icon || '');
    await api('PATCH', '/api/admin/groups/' + g.id, { name: name.trim(), icon: icon || '' });
    await load();
  }

  async function removeGroup(g) {
    if (!confirm('删除分组「' + g.name + '」及其下所有卡片？')) return;
    await api('DELETE', '/api/admin/groups/' + g.id);
    if (state.selected === g.id) state.selected = null;
    await load();
  }

  /* ---------- 卡片 ---------- */

  function groupIds(gid) {
    return state.items.filter((i) => i.group_id === gid).map((i) => i.id);
  }

  async function commitItemOrder(layout) {
    await api('POST', '/api/admin/items/reorder', { layout });
    await load();
  }

  async function moveItem(idx, delta) {
    const gid = state.selected;
    const ids = groupIds(gid);
    const t = idx + delta;
    if (t < 0 || t >= ids.length) return;
    [ids[idx], ids[t]] = [ids[t], ids[idx]];
    await commitItemOrder({ [gid]: ids });
  }

  async function moveItemToGroup(itemId, targetGid) {
    const it = state.items.find((x) => x.id === itemId);
    if (!it || it.group_id === targetGid) return;
    const srcIds = groupIds(it.group_id).filter((id) => id !== itemId);
    const dstIds = groupIds(targetGid).concat([itemId]);
    await commitItemOrder({ [it.group_id]: srcIds, [targetGid]: dstIds });
  }

  function renderItems() {
    const box = document.getElementById('item-list');
    const title = document.getElementById('items-title');
    box.innerHTML = '';
    const g = state.groups.find((x) => x.id === state.selected);
    title.textContent = g ? '卡片 · ' + g.name : '卡片';
    const list = state.items.filter((it) => it.group_id === state.selected);
    if (!list.length) {
      box.appendChild(el('p', 'hint', g ? '这个分组还没有卡片，点右上角新增。' : '先在左侧选一个分组。'));
      return;
    }
    list.forEach((it, idx) => {
      const row = el('div', 'item-row');
      row.draggable = true;
      row.dataset.iid = String(it.id);
      row.dataset.idx = String(idx);
      row.appendChild(el('span', 'gdrag', '⠿'));
      row.appendChild(iconNode(it.icon));
      const meta = el('div', 'meta');
      meta.appendChild(el('div', 'iname', it.name));
      const url = it.url_lan || it.url_wan || '';
      meta.appendChild(el('div', 'iurl', url));
      row.appendChild(meta);
      const ops = el('div', 'ops');
      const up = el('button', 'icon-btn', '↑');
      up.type = 'button';
      up.title = '上移';
      up.addEventListener('click', () => moveItem(idx, -1));
      const down = el('button', 'icon-btn', '↓');
      down.type = 'button';
      down.title = '下移';
      down.addEventListener('click', () => moveItem(idx, 1));
      const edit = el('button', 'icon-btn', '✎');
      edit.type = 'button';
      edit.addEventListener('click', () => openItemDialog(it));
      const del = el('button', 'icon-btn', '✕');
      del.type = 'button';
      del.addEventListener('click', async () => {
        if (!confirm('删除卡片「' + it.name + '」？')) return;
        await api('DELETE', '/api/admin/items/' + it.id);
        await load();
      });
      [up, down, edit, del].forEach((b) => ops.appendChild(b));
      row.appendChild(ops);
      box.appendChild(row);
    });
  }

  /* ---------- 弹窗 ---------- */

  const dlg = document.getElementById('dlg');
  const dlgForm = document.getElementById('dlg-form');
  const dlgBody = document.getElementById('dlg-body');
  const dlgTitle = document.getElementById('dlg-title');
  let editing = null;

  function field(label, name, value, opts) {
    const o = opts || {};
    const wrap = el('label', 'field' + (o.wide ? ' wide' : ''));
    wrap.appendChild(el('span', null, label));
    let input;
    if (o.type === 'select') {
      input = el('select');
      o.options.forEach(([v, t]) => {
        const op = el('option', null, t);
        op.value = v;
        input.appendChild(op);
      });
      input.value = value === undefined || value === null ? '' : String(value);
    } else {
      input = el('input');
      input.type = o.type || 'text';
      input.value = value === undefined || value === null ? '' : value;
      if (o.placeholder) input.placeholder = o.placeholder;
      if (o.maxlength) input.maxLength = o.maxlength;
    }
    input.name = name;
    wrap.appendChild(input);
    if (o.hint) wrap.appendChild(el('span', 'hint', o.hint));
    return wrap;
  }

  function openItemDialog(item) {
    editing = item || null;
    dlgTitle.textContent = item ? '编辑卡片' : '新增卡片';
    dlgBody.innerHTML = '';
    const gOptions = state.groups.map((g) => [String(g.id), g.name]);
    dlgBody.appendChild(field('名称', 'name', item ? item.name : '', { maxlength: 60 }));
    dlgBody.appendChild(field('分组', 'group_id', item ? item.group_id : (state.selected || ''), { type: 'select', options: gOptions }));
    const urlLanField = field('内网地址', 'url_lan', item ? item.url_lan : '', { wide: true, placeholder: 'http://192.168.1.10:8090' });
    dlgBody.appendChild(urlLanField);
    dlgBody.appendChild(field('外网地址', 'url_wan', item ? item.url_wan : '', { wide: true, placeholder: 'https://home.example.com' }));
    /* 图标：可以手填 emoji / /i/xxx.webp，也可以直接"从网址获取"。
       新增卡片时，地址填完停手 900ms 就自动抓一次——这是用户要的一步到位。 */
    const iconField = field('图标（emoji 或 /i/xxx.webp）', 'icon', item ? item.icon : '', { wide: true });
    const iconInput = iconField.querySelector('input');
    dlgBody.appendChild(iconField);

    const iconBar = el('div', 'icon-bar wide');
    const grabBtn = el('button', 'btn mini', '⤓ 从网址获取');
    grabBtn.type = 'button';
    const iconStatus = el('span', 'hint icon-status', '');
    const iconPreview = el('img', 'icon-preview');
    iconPreview.alt = '';
    iconPreview.hidden = true;
    iconBar.appendChild(grabBtn);
    iconBar.appendChild(iconPreview);
    iconBar.appendChild(iconStatus);
    dlgBody.appendChild(iconBar);

    function syncPreview() {
      const v = (iconInput.value || '').trim();
      const show = v && (v.startsWith('/') || /^https?:\/\//i.test(v));
      iconPreview.hidden = !show;
      if (show) iconPreview.src = v;
    }
    function setIconStatus(text, kind) {
      iconStatus.textContent = text || '';
      iconStatus.className = 'hint icon-status' + (kind ? ' ' + kind : '');
    }

    iconInput.addEventListener('input', () => {
      iconInput.dataset.auto = '';   // 手动改过就不再自动覆盖
      syncPreview();
      setIconStatus('');
    });
    syncPreview();

    let grabbing = false;
    async function grabIcon(silent) {
      if (grabbing) return;
      const lan = dlgBody.querySelector('input[name="url_lan"]');
      const wan = dlgBody.querySelector('input[name="url_wan"]');
      const target = ((lan && lan.value) || (wan && wan.value) || '').trim();
      if (!target) {
        if (!silent) setIconStatus('先填内网或外网地址', 'bad');
        return;
      }
      grabbing = true;
      grabBtn.disabled = true;
      setIconStatus('正在抓图标…');
      try {
        const r = await api('POST', '/api/admin/icon-from-url', { url: target });
        iconInput.value = r.icon;
        iconInput.dataset.auto = '1';
        syncPreview();
        let host = '';
        try { host = new URL(r.source).host; } catch (e) { host = r.source; }
        if (r.reused) {
          setIconStatus('图标库里已有这张，直接复用', 'ok');
        } else {
          setIconStatus('已从 ' + host + ' 取到 ' + Math.round((r.bytes || 0) / 1024) + ' KB', 'ok');
        }
      } catch (ex) {
        setIconStatus(ex.message, 'bad');
      } finally {
        grabbing = false;
        grabBtn.disabled = false;
      }
    }
    grabBtn.addEventListener('click', () => grabIcon(false));

    // 自动模式只在"新增"时启用；编辑老卡片不擅自换掉人家选过的图标
    if (!item) {
      const lanInput = urlLanField.querySelector('input');
      let timer = 0;
      lanInput.addEventListener('input', () => {
        clearTimeout(timer);
        const typed = (lanInput.value || '').trim();
        if (!/^https?:\/\//i.test(typed) && !/^[\w.-]+(:\d+)?(\/|$)/.test(typed)) return;
        timer = setTimeout(() => {
          if (iconInput.dataset.auto === '1' || !iconInput.value) grabIcon(true);
        }, 900);
      });
      lanInput.addEventListener('blur', () => {
        clearTimeout(timer);
        if (iconInput.dataset.auto === '1' || !iconInput.value) grabIcon(true);
      });
    }
    const picker = el('div', 'wide');
    const pickBtn = el('button', 'btn mini', '从图标库选');
    pickBtn.type = 'button';
    pickBtn.addEventListener('click', () => {
      const grid = el('div', 'icon-grid');
      state.icons.forEach((ic) => {
        const cell = el('div', 'icon-cell');
        const img = el('img');
        img.src = ic.url;
        img.alt = ic.name;
        cell.appendChild(img);
        cell.addEventListener('click', () => {
          const input = dlgBody.querySelector('input[name="icon"]');
          input.value = ic.url;
          grid.remove();
        });
        grid.appendChild(cell);
      });
      if (!state.icons.length) grid.appendChild(el('p', 'hint', '图标库还是空的'));
      dlgBody.appendChild(grid);
    });
    picker.appendChild(pickBtn);
    dlgBody.appendChild(picker);
    dlgBody.appendChild(field('描述', 'description', item ? item.description : '', { wide: true, maxlength: 200 }));
    dlgBody.appendChild(field('打开方式', 'target', item ? item.target : '_blank', {
      type: 'select',
      options: [['_blank', '新标签页'], ['_self', '当前页']],
    }));
    dlg.showModal();
  }

  dlgForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(dlgForm);
    const body = Object.fromEntries(fd.entries());
    body.group_id = Number(body.group_id);
    try {
      if (editing) {
        await api('PATCH', '/api/admin/items/' + editing.id, body);
      } else {
        await api('POST', '/api/admin/items', body);
      }
      dlg.close();
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  });

  document.getElementById('dlg-cancel').addEventListener('click', () => dlg.close());
  document.getElementById('btn-add-item').addEventListener('click', () => {
    if (!state.groups.length) return alert('请先创建一个分组');
    openItemDialog(null);
  });
  document.getElementById('btn-add-group').addEventListener('click', async () => {
    const name = prompt('新分组名称');
    if (!name || !name.trim()) return;
    await api('POST', '/api/admin/groups', { name: name.trim() });
    await load();
  });

  /* ---------- 图标库 ---------- */

  function renderIcons() {
    const grid = document.getElementById('icon-grid');
    if (!grid) return;
    grid.innerHTML = '';
    if (!state.icons.length) {
      grid.appendChild(el('p', 'hint', '还没有上传过图标。'));
      return;
    }
    state.icons.forEach((ic) => {
      const cell = el('div', 'icon-cell');
      const img = el('img');
      img.src = ic.url;
      img.alt = ic.name;
      cell.appendChild(img);
      const nm = el('span', 'nm', ic.name);
      nm.title = '点击改名';
      nm.addEventListener('click', () => startRename(cell, ic));
      cell.appendChild(nm);
      if (ic.used) cell.appendChild(el('span', 'used', '被 ' + ic.used + ' 张卡片使用'));
      else cell.appendChild(el('span', 'used unused', '未使用'));
      const ops = el('div', 'ops');
      const copy = el('button', 'icon-btn', '⧉');
      copy.type = 'button';
      copy.title = '复制地址';
      copy.addEventListener('click', () => {
        navigator.clipboard.writeText(location.origin + ic.url).then(() => {
          copy.textContent = '✓';
          setTimeout(() => { copy.textContent = '⧉'; }, 1200);
        });
      });
      const del = el('button', 'icon-btn', '✕');
      del.type = 'button';
      del.title = '删除';
      del.addEventListener('click', async () => {
        if (!confirm('删除图标 ' + ic.name + '？')) return;
        try {
          await api('DELETE', '/api/admin/icons/' + ic.id);
          await load();
        } catch (ex) {
          alert(ex.message);
        }
      });
      ops.appendChild(copy);
      ops.appendChild(del);
      cell.appendChild(ops);
      grid.appendChild(cell);
    });
  }

  /* 行内改名：点名字变输入框，Enter/失焦保存，Esc 放弃 */
  function startRename(cell, ic) {
    if (cell.querySelector('.rename')) return;
    const nm = cell.querySelector('.nm');
    if (!nm) return;
    const inp = el('input', 'rename');
    inp.type = 'text';
    inp.value = ic.name;
    inp.maxLength = 80;
    nm.replaceWith(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const v = inp.value.trim();
      if (!save || !v || v === ic.name) {
        // 没改动就原地还原，不触整表重渲染（免得滚动位置被重置）
        const back = el('span', 'nm', ic.name);
        back.title = '点击改名';
        back.addEventListener('click', () => startRename(cell, ic));
        inp.replaceWith(back);
        return;
      }
      try {
        await api('PATCH', '/api/admin/icons/' + ic.id, { name: v });
        ic.name = v;
        await load();
      } catch (ex) {
        alert(ex.message);
        await load();
      }
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  }

  document.getElementById('icon-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await api('POST', '/api/admin/icons', fd);
      e.target.value = '';
      await load();
      if (r && r.reused) alert('这张图标库里已经有了，直接复用，没有重复保存。');
    } catch (ex) {
      alert(ex.message);
    }
  });

  /* ---------- 首页壁纸库 ---------- */

  function renderBackground() {
    const grid = document.getElementById('bg-grid');
    const empty = document.getElementById('bg-empty');
    const clear = document.getElementById('bg-clear');
    const list = state.backgrounds || [];
    grid.innerHTML = '';
    empty.hidden = list.length > 0;
    clear.hidden = list.length === 0;

    list.forEach((bg, i) => {
      const tile = el('div', 'bg-tile');
      const img = el('img');
      img.src = bg.url;
      img.alt = bg.name || '';
      img.loading = 'lazy';
      tile.appendChild(img);
      // 序号 = 轮播顺序，比拖拽直观，也省掉一套拖拽实现
      tile.appendChild(el('span', 'bg-idx', String(i + 1)));

      const ops = el('span', 'bg-tile-ops');
      const up = el('button', null, '\u2196');
      up.type = 'button';
      up.title = '前移一位';
      up.disabled = i === 0;
      up.addEventListener('click', () => moveBackground(bg, -1));
      const down = el('button', null, '\u2198');
      down.type = 'button';
      down.title = '后移一位';
      down.disabled = i === list.length - 1;
      down.addEventListener('click', () => moveBackground(bg, 1));
      const del = el('button', null, '\u2715');
      del.type = 'button';
      del.title = '删除这张';
      del.addEventListener('click', () => removeBackground(bg));
      [up, down, del].forEach((b) => ops.appendChild(b));
      tile.appendChild(ops);
      grid.appendChild(tile);
    });
  }

  async function moveBackground(bg, delta) {
    try {
      await api('POST', '/api/admin/backgrounds/' + bg.id + '/move', { delta });
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  }

  async function removeBackground(bg) {
    if (!confirm('删除这张壁纸？文件会一起删掉，其余壁纸不受影响。')) return;
    try {
      await api('DELETE', '/api/admin/backgrounds/' + bg.id);
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  }

  const MAX_BG_FILE = 8 * 1024 * 1024;

  // 一次传一张；撞上写限流（429）就等 3 秒重试，最多 3 次。
  // 服务端上传额度已经放到 600/分钟，这里纯粹是双保险：
  // 万一别的标签页也在传，不该让用户重选 90 张。
  async function uploadBgOne(file, onWait) {
    for (let attempt = 0; ; attempt += 1) {
      const fd = new FormData();
      fd.append('file', file);
      try {
        await api('POST', '/api/admin/background', fd);
        return;
      } catch (ex) {
        if (ex.status !== 429 || attempt >= 3) throw ex;
        onWait(attempt + 1);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  const bgFile = document.getElementById('bg-file');

  // 支持多选：一张一张串行传，单张失败不影响其余，最后统一报错。
  // 超 8 MB 的只跳过那一张——原来是整批拒绝，90 张里混一张超大图就全白传了。
  bgFile.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const label = bgFile.parentElement;
    const txt = label.firstChild;
    const old = txt.nodeValue;
    label.classList.add('busy');
    const failed = [];
    let done = 0;
    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const tag = files.length > 1 ? '（' + (i + 1) + '/' + files.length + '）' : '';
        if (file.size > MAX_BG_FILE) {
          failed.push(file.name + '：超过 8 MB，已跳过');
          continue;
        }
        txt.nodeValue = '上传中…' + tag;
        try {
          await uploadBgOne(file, (n) => {
            txt.nodeValue = '触发限流，3 秒后重试第 ' + n + ' 次…' + tag;
          });
          done += 1;
        } catch (ex) {
          failed.push(file.name + '：' + ex.message);
        }
      }
    } finally {
      txt.nodeValue = old;
      label.classList.remove('busy');
      e.target.value = '';
      await load();
    }
    if (failed.length) {
      alert(
        (done ? '成功 ' + done + ' 张，' : '') +
        '以下 ' + failed.length + ' 张没传上去：\n' + failed.join('\n')
      );
    }
  });

  document.getElementById('bg-clear').addEventListener('click', async () => {
    if (!confirm('清空壁纸库？所有壁纸文件都会被删掉，首页回到纯色背景。')) return;
    try {
      await api('DELETE', '/api/admin/background');
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  });

  /* ---------- 设置 ---------- */

  function fillSettings() {
    const f = document.getElementById('settings-form');
    Object.entries(state.settings).forEach(([k, v]) => {
      const input = f.querySelector('[name="' + k + '"]');
      if (input) input.value = v;
    });
  }

  // 壁纸设置是独立页面：字段仍存在同一张 setting 表里，只是表单换了 id
  function fillWallpaper() {
    const f = document.getElementById('wallpaper-form');
    if (!f) return;
    Object.entries(state.settings).forEach(([k, v]) => {
      const input = f.querySelector('[name="' + k + '"]');
      if (input) input.value = v;
    });
    paintRanges();
  }

  /* ---------- 搜索引擎编辑器 ----------
     存的是 JSON 字符串，渲染成一行行的输入框。改完点「保存搜索引擎」提交，
     所以在 submit 里再读回成数组塞进 body。 */

  const ENGINES_MAX = 8;
  const ENGINE_PRESETS = [
    { name: '百度', url: 'https://www.baidu.com/s?wd=', hint: '回车搜索' },
    { name: '谷歌', url: 'https://www.google.com/search?q=', hint: '需能访问' }
  ];

  function readEngines() {
    const raw = state.settings.search_engines;
    if (Array.isArray(raw)) return raw;
    try {
      const parsed = JSON.parse(raw || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function engineRow(item) {
    const row = document.createElement('div');
    row.className = 'engine-row';

    const name = document.createElement('input');
    name.type = 'text';
    name.className = 'er-name';
    name.maxLength = 20;
    name.placeholder = '名称';
    name.value = item.name || '';

    const hint = document.createElement('input');
    hint.type = 'text';
    hint.className = 'er-hint';
    hint.maxLength = 20;
    hint.placeholder = '提示（可空）';
    hint.value = item.hint || '';

    const url = document.createElement('input');
    url.type = 'text';
    url.className = 'er-url';
    url.maxLength = 500;
    url.placeholder = 'https://www.baidu.com/s?wd=';
    url.value = item.url || '';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn mini danger er-del';
    del.textContent = '删除';
    del.addEventListener('click', () => {
      row.remove();
      paintEngineCount();
    });

    row.appendChild(name);
    row.appendChild(hint);
    row.appendChild(url);
    row.appendChild(del);
    return row;
  }

  function paintEngineCount() {
    const box = document.getElementById('engine-rows');
    const out = document.getElementById('engine-count');
    const n = box ? box.children.length : 0;
    if (out) {
      out.textContent = n >= ENGINES_MAX ? '最多 ' + ENGINES_MAX + ' 个，已满' : n + ' / ' + ENGINES_MAX;
    }
    const add = document.getElementById('engine-add');
    if (add) add.disabled = n >= ENGINES_MAX;
  }

  function renderEngines(list) {
    const box = document.getElementById('engine-rows');
    if (!box) return;
    box.textContent = '';
    (list || readEngines()).forEach((item) => {
      box.appendChild(engineRow(item));
    });
    paintEngineCount();
  }

  function collectEngines() {
    const box = document.getElementById('engine-rows');
    if (!box) return [];
    return Array.prototype.map.call(box.children, (row) => ({
      name: (row.querySelector('.er-name').value || '').trim(),
      hint: (row.querySelector('.er-hint').value || '').trim(),
      url: (row.querySelector('.er-url').value || '').trim()
    })).filter((e) => e.name && e.url);
  }

  const engineAdd = document.getElementById('engine-add');
  if (engineAdd) {
    engineAdd.addEventListener('click', () => {
      const box = document.getElementById('engine-rows');
      if (!box || box.children.length >= ENGINES_MAX) return;
      box.appendChild(engineRow({ name: '', url: '', hint: '' }));
      paintEngineCount();
      const last = box.lastElementChild;
      if (last) last.querySelector('.er-name').focus();
    });
  }

  const engineRestore = document.getElementById('engine-restore');
  if (engineRestore) {
    engineRestore.addEventListener('click', () => {
      if (!confirm('把搜索引擎恢复成「百度 + 谷歌」？改完还要点「保存搜索引擎」才会生效。')) return;
      renderEngines(ENGINE_PRESETS.map((e) => ({ ...e })));
    });
  }

  /* 滑块旁边的数值：拖的时候实时跟手，加载时也要先把初始值画出来 */
  function paintRanges() {
    document.querySelectorAll('#wallpaper-form input[type="range"]').forEach((input) => {
      const out = document.getElementById(input.name + '-val');
      if (out) out.textContent = input.value;
    });
  }

  document.getElementById('wallpaper-form').addEventListener('input', (e) => {
    if (e.target.type !== 'range') return;
    const out = document.getElementById(e.target.name + '-val');
    if (out) out.textContent = e.target.value;
  });

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    try {
      await api('PUT', '/api/admin/settings', body);
      const ok = document.getElementById('settings-ok');
      ok.hidden = false;
      setTimeout(() => { ok.hidden = true; }, 2000);
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  });

  // 壁纸设置：只提交壁纸相关字段，其余设置不动
  document.getElementById('wallpaper-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    try {
      await api('PUT', '/api/admin/settings', body);
      const ok = document.getElementById('wallpaper-ok');
      ok.hidden = false;
      setTimeout(() => { ok.hidden = true; }, 2000);
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  });

  // 搜索引擎设置：编辑器不是 input，单独收集成数组提交
  document.getElementById('engine-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('PUT', '/api/admin/settings', { search_engines: collectEngines() });
      const ok = document.getElementById('engine-ok');
      ok.hidden = false;
      setTimeout(() => { ok.hidden = true; }, 2000);
      await load();
    } catch (ex) {
      alert(ex.message);
    }
  });

  /* ---------- 账号密码 ---------- */

  const pwForm = document.getElementById('password-form');
  if (pwForm) {
    const pwOk = document.getElementById('password-ok');
    const pwErr = document.getElementById('password-err');
    const pwSay = (text, isErr) => {
      pwOk.hidden = !!isErr || !text;
      pwErr.hidden = !isErr;
      if (isErr) pwErr.textContent = text;
      else pwOk.textContent = text;
    };
    pwForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = pwForm.elements;
      const oldPw = f.old.value;
      const newPw = f.new.value;
      if (!oldPw) return pwSay('请填写原密码', true);
      if (newPw.length < 8) return pwSay('新密码至少 8 位', true);
      if (newPw !== f.confirm.value) return pwSay('两次输入的新密码不一致', true);
      if (newPw === oldPw) return pwSay('新密码不能与原密码相同', true);
      pwSay('', false);
      try {
        await api('POST', '/api/admin/password', { old: oldPw, new: newPw });
        pwForm.reset();
        pwSay('密码已修改，下次登录请使用新密码', false);
      } catch (ex) {
        pwSay(ex.message, true);
      }
    });
  }

  /* ---------- 备份 ---------- */

  document.getElementById('btn-restore').addEventListener('click', async () => {
    const input = document.getElementById('restore-file');
    if (!input.files[0]) return alert('先选一个 zip 备份包');
    if (!confirm('确认恢复？当前数据库会先另存为 app.db.bak.*')) return;
    const fd = new FormData();
    fd.append('file', input.files[0]);
    try {
      await api('POST', '/api/admin/restore', fd);
      alert('恢复完成，建议重启容器后刷新');
      location.reload();
    } catch (ex) {
      alert(ex.message);
    }
  });

  /* ---------- 对象存储备份 ---------- */

  const s3Form = document.getElementById('s3-form');
  const s3Msg = document.getElementById('s3-msg');

  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }

  function s3Say(text, isErr) {
    s3Msg.textContent = text || '';
    s3Msg.classList.toggle('err', !!isErr);
  }

  function s3Fill(cfg) {
    const f = s3Form.elements;
    f.s3_endpoint.value = cfg.s3_endpoint || '';
    f.s3_region.value = cfg.s3_region || 'us-east-1';
    f.s3_bucket.value = cfg.s3_bucket || '';
    f.s3_access_key.value = cfg.s3_access_key || '';
    f.s3_secret_key.value = '';                    // 明文永不回显
    f.s3_secret_key.placeholder = cfg.has_secret ? '已设置，留空不修改' : '未设置';
    f.s3_prefix.value = cfg.s3_prefix || 'homedeck/';
    // 频率下拉只有几个常用档；库里若存了别的值（比如 1 小时），
    // 直接赋值会让 select 变空白，所以动态补一个选项
    const sel = f.s3_backup_every_h;
    const every = String(cfg.s3_backup_every_h || '24');
    if (!Array.prototype.some.call(sel.options, (o) => o.value === every)) {
      sel.appendChild(new Option('每 ' + every + ' 小时（自定义）', every));
    }
    sel.value = every;
    f.s3_keep.value = String(cfg.s3_keep || '7');
    f.s3_path_style.checked = String(cfg.s3_path_style) === '1';
    f.s3_verify_tls.checked = String(cfg.s3_verify_tls) === '1';
    f.s3_backup_enabled.checked = String(cfg.s3_backup_enabled) === '1';
  }

  function s3Payload() {
    const f = s3Form.elements;
    return {
      s3_endpoint: f.s3_endpoint.value.trim(),
      s3_region: f.s3_region.value.trim(),
      s3_bucket: f.s3_bucket.value.trim(),
      s3_access_key: f.s3_access_key.value.trim(),
      s3_secret_key: f.s3_secret_key.value,
      s3_prefix: f.s3_prefix.value.trim(),
      s3_backup_every_h: f.s3_backup_every_h.value,
      s3_keep: f.s3_keep.value,
      s3_path_style: f.s3_path_style.checked,
      s3_verify_tls: f.s3_verify_tls.checked,
      s3_backup_enabled: f.s3_backup_enabled.checked,
    };
  }

  // host.docker.internal 是 Docker Desktop 专有名称，Linux 上必然解析失败，
  // 与其让请求跑一圈再报 Errno -2，不如当场拦住
  function s3HostCheck() {
    const ep = s3Form.elements.s3_endpoint.value.trim();
    const m = /^[a-z]+:\/\/([^/:]+)/i.exec(ep);
    if (!m) return true;
    const host = m[1].toLowerCase();
    if (host === 'host.docker.internal' || host === 'gateway.docker.internal') {
      s3Say('host.docker.internal 只在 Mac/Windows 版 Docker 存在，Linux 上解析不了——请改填宿主机的局域网 IP', true);
      return false;
    }
    return true;
  }

  async function loadS3Files() {
    const hint = document.getElementById('s3-files-hint');
    const tb = document.querySelector('#s3-files tbody');
    tb.innerHTML = '';
    try {
      const d = await api('GET', '/api/admin/backup/s3/files');
      const files = d.files || [];
      hint.textContent = files.length
        ? '共 ' + files.length + ' 份，最新的在最上面。恢复前会自动把当前库另存一份。'
        : '还没有远端备份。配好之后点「立即备份」试一次。';
      files.forEach((f) => {
        // 后端返回的是完整 key；列表里只显示文件名
        const name = String(f.key || '').split('/').pop();
        const tr = el('tr');
        tr.appendChild(el('td', 'mono ellip', name));
        tr.appendChild(el('td', 'num mono', fmtSize(f.size)));
        tr.appendChild(el('td', 'mono', fmtDT(f.last_modified)));
        const td = el('td');
        const bR = el('button', 'btn mini', '恢复');
        bR.type = 'button';
        bR.addEventListener('click', async () => {
          if (!confirm('从 ' + name + ' 恢复？当前数据会先另存为 app.db.bak.*')) return;
          bR.disabled = true;
          try {
            await api('POST', '/api/admin/backup/s3/restore', { key: f.key });
            alert('恢复完成，建议重启容器后刷新');
            location.reload();
          } catch (ex) {
            alert(ex.message);
            bR.disabled = false;
          }
        });
        const bD = el('button', 'btn mini danger', '删除');
        bD.type = 'button';
        bD.addEventListener('click', async () => {
          if (!confirm('删除远端备份 ' + name + '？不可恢复')) return;
          try {
            await api('DELETE', '/api/admin/backup/s3/files', { key: f.key });
            await loadS3Files();
          } catch (ex) {
            alert(ex.message);
          }
        });
        td.appendChild(bR);
        td.appendChild(bD);
        tr.appendChild(td);
        tb.appendChild(tr);
      });
    } catch (ex) {
      hint.textContent = ex.message;
    }
  }

  async function loadBackupLog() {
    const tb = document.querySelector('#backup-log tbody');
    if (!tb) return;
    tb.innerHTML = '';
    try {
      const d = await api('GET', '/api/admin/backup/log?limit=20');
      (d.rows || []).forEach((r) => {
        const tr = el('tr');
        tr.appendChild(el('td', 'mono', fmtDT(r.created_at)));
        tr.appendChild(el('td', null, r.action));
        tr.appendChild(el('td', 'mono ellip', r.target || '—'));
        const st = el('td');
        st.appendChild(el('span', 'tag ' + (r.status === 'ok' ? 'ok' : 'bad'),
          r.status === 'ok' ? '成功' : '失败'));
        tr.appendChild(st);
        tr.appendChild(el('td', 'dim', r.message || ''));
        tb.appendChild(tr);
      });
      if (!tb.children.length) {
        const tr = el('tr');
        const td = el('td', 'dim', '还没有备份记录');
        td.colSpan = 5;
        tr.appendChild(td);
        tb.appendChild(tr);
      }
    } catch (ex) {
      /* 静默：列表读不到不该打断页面 */
    }
  }

  async function loadS3() {
    try {
      s3Fill(await api('GET', '/api/admin/backup/s3'));
    } catch (ex) {
      s3Say(ex.message, true);
    }
    await Promise.all([loadS3Files(), loadBackupLog()]);
  }

  if (s3Form) {
    s3Form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!s3HostCheck()) return;
      try {
        const cfg = await api('PUT', '/api/admin/backup/s3', s3Payload());
        s3Fill(cfg);
        s3Say('配置已保存');
        await loadS3Files();
      } catch (ex) {
        s3Say(ex.message, true);
      }
    });

    document.getElementById('btn-s3-test').addEventListener('click', async () => {
      if (!s3HostCheck()) return;
      s3Say('正在连接…');
      try {
        const r = await api('POST', '/api/admin/backup/s3/test', s3Payload());
        s3Say(r.message);
      } catch (ex) {
        s3Say(ex.message, true);
      }
    });

    document.getElementById('btn-s3-run').addEventListener('click', async () => {
      const btn = document.getElementById('btn-s3-run');
      btn.disabled = true;
      s3Say('正在打包并上传…');
      try {
        const r = await api('POST', '/api/admin/backup/s3/run', {});
        let msg = '已上传 ' + r.key + '（' + fmtSize(r.size) + '）';
        if (r.deleted) msg += '，清理 ' + r.deleted + ' 份超出保留数的旧备份';
        s3Say(msg);
        await Promise.all([loadS3Files(), loadBackupLog()]);
      } catch (ex) {
        s3Say(ex.message, true);
        await loadBackupLog();
      } finally {
        btn.disabled = false;
      }
    });
  }

  /* ---------- 日志 ---------- */

  function renderAudit(rows) {
    const tb = document.querySelector('#audit-table tbody');
    if (!tb) return;
    tb.innerHTML = '';
    (rows || []).forEach((r) => {
      const tr = el('tr');
      [r.created_at, r.user_id || '-', r.action, r.target || '-', r.ip || '-'].forEach((v) => {
        tr.appendChild(el('td', null, String(v)));
      });
      tb.appendChild(tr);
    });
  }

  /* ---------- 拖拽排序 ---------- */

  let drag = null;

  function clearMarks() {
    document
      .querySelectorAll('.dz-before,.dz-after,.dz-target,.dragging')
      .forEach((n) => n.classList.remove('dz-before', 'dz-after', 'dz-target', 'dragging'));
  }

  function dropSide(e, node) {
    const r = node.getBoundingClientRect();
    return e.clientY - r.top < r.height / 2 ? 'before' : 'after';
  }

  document.addEventListener('dragstart', (e) => {
    const li = e.target.closest('#group-list li[data-gid]');
    if (li) {
      drag = { kind: 'group', gid: Number(li.dataset.gid) };
      li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', li.dataset.gid);
      return;
    }
    const row = e.target.closest('.item-row[data-iid]');
    if (row) {
      drag = { kind: 'item', iid: Number(row.dataset.iid) };
      row.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', row.dataset.iid);
    }
  });

  document.addEventListener('dragover', (e) => {
    if (!drag) return;
    if (drag.kind === 'group') {
      const li = e.target.closest('#group-list li[data-gid]');
      if (!li) return;
      e.preventDefault();
      const side = dropSide(e, li);
      clearMarks();
      li.classList.add(side === 'before' ? 'dz-before' : 'dz-after');
      return;
    }
    // 卡片：既可拖到另一张卡片上排序，也可拖到左侧分组实现跨组
    const gLi = e.target.closest('#group-list li[data-gid]');
    if (gLi) {
      e.preventDefault();
      clearMarks();
      gLi.classList.add('dz-target');
      return;
    }
    const row = e.target.closest('.item-row[data-iid]');
    if (row) {
      e.preventDefault();
      const side = dropSide(e, row);
      clearMarks();
      row.classList.add(side === 'before' ? 'dz-before' : 'dz-after');
    }
  });

  document.addEventListener('drop', async (e) => {
    if (!drag) return;
    e.preventDefault();
    const snapshot = drag;
    drag = null;

    if (snapshot.kind === 'group') {
      const li = e.target.closest('#group-list li[data-gid]');
      if (!li) return clearMarks();
      const before = dropSide(e, li) === 'before';
      const from = state.groups.findIndex((g) => g.id === snapshot.gid);
      const anchor = state.groups.findIndex((g) => g.id === Number(li.dataset.gid));
      if (from < 0 || anchor < 0 || from === anchor) return clearMarks();
      const [moved] = state.groups.splice(from, 1);
      let insert = anchor + (before ? 0 : 1);
      if (from < insert) insert -= 1;
      state.groups.splice(insert, 0, moved);
      try {
        await api('POST', '/api/admin/groups/reorder', { ids: state.groups.map((g) => g.id) });
        await load();
      } catch (ex) {
        alert(ex.message);
        await load();
      }
      return;
    }

    const gLi = e.target.closest('#group-list li[data-gid]');
    if (gLi) {
      try {
        await moveItemToGroup(snapshot.iid, Number(gLi.dataset.gid));
      } catch (ex) {
        alert(ex.message);
        await load();
      }
      return;
    }

    const row = e.target.closest('.item-row[data-iid]');
    if (!row) return clearMarks();
    const before = dropSide(e, row) === 'before';
    const targetId = Number(row.dataset.iid);
    if (targetId === snapshot.iid) return clearMarks();
    const ids = groupIds(state.selected);
    const from = ids.indexOf(snapshot.iid);
    let to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return clearMarks();
    ids.splice(from, 1);
    if (!before) to += 1;
    if (from < to) to -= 1;
    ids.splice(to, 0, snapshot.iid);
    try {
      await commitItemOrder({ [state.selected]: ids });
    } catch (ex) {
      alert(ex.message);
      await load();
    }
  });

  document.addEventListener('dragend', () => {
    drag = null;
    clearMarks();
  });

  /* ---------- 访问统计 ---------- */

  const visitDays = 14;

  function fmtDT(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    const p = (n) => String(n).padStart(2, '0');
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  async function loadVisits() {
    let d;
    try {
      d = await api('GET', '/api/admin/visits?days=' + visitDays);
    } catch (ex) {
      alert(ex.message);
      return;
    }
    renderVisits(d);
  }

  function renderVisits(d) {
    const k = d.kpi;

    /* KPI */
    const box = document.getElementById('visit-kpis');
    box.innerHTML = '';
    [
      ['总打开', k.total, '累计'],
      ['今日', k.today, d.range.end],
      ['近 7 天', k.week, '含今日'],
      ['独立访客', k.uniq_total, '近 7 天 ' + k.uniq_week + ' 个'],
      ['内网 / 外网', d.net.lan + ' / ' + d.net.wan, '近 7 天打开次数'],
      ['从未打开', k.never, '共 ' + k.items + ' 张卡片']
    ].forEach((row) => {
      const c = el('div', 'kpi');
      c.appendChild(el('span', 'kpi-label', row[0]));
      c.appendChild(el('strong', 'kpi-value', String(row[1])));
      c.appendChild(el('span', 'kpi-sub', row[2]));
      box.appendChild(c);
    });

    document.getElementById('visit-range-hint').textContent =
      '趋势区间 ' + d.range.start + ' ~ ' + d.range.end +
      ' · 记录保留 ' + d.keep_days + ' 天';

    /* 每日柱状 */
    const chart = document.getElementById('visit-chart');
    chart.innerHTML = '';
    const max = Math.max(1, ...d.trend.map((x) => x.n));
    d.trend.forEach((x) => {
      const col = el('div', 'vbar');
      col.title = x.day + ' · ' + x.n + ' 次';
      col.appendChild(el('span', 'vbar-n', x.n ? String(x.n) : '·'));
      const fill = el('div', 'vbar-fill');
      fill.style.height = Math.round((x.n / max) * 100) + '%';
      if (!x.n) fill.classList.add('zero');
      col.appendChild(fill);
      col.appendChild(el('span', 'vbar-day', x.day.slice(5)));
      chart.appendChild(col);
    });

    /* 卡片排行（含 0 次） */
    const rank = document.querySelector('#visit-rank tbody');
    rank.innerHTML = '';
    d.rank.forEach((r, i) => {
      const tr = el('tr');
      if (!r.n) tr.classList.add('is-zero');
      tr.appendChild(el('td', 'num', String(i + 1)));
      tr.appendChild(el('td', '', r.name));
      tr.appendChild(el('td', '', r.group || '—'));
      tr.appendChild(el('td', 'num', String(r.n)));
      tr.appendChild(el('td', '', r.last ? fmtDT(r.last) : '—'));
      rank.appendChild(tr);
    });
    if (!d.rank.length) {
      const tr = el('tr');
      const td = el('td', 'dim', '还没有卡片');
      td.colSpan = 5;
      tr.appendChild(td);
      rank.appendChild(tr);
    }

    /* 最近打开明细 */
    const log = document.querySelector('#visit-log tbody');
    log.innerHTML = '';
    d.recent.forEach((r) => {
      const tr = el('tr');
      tr.appendChild(el('td', '', fmtDT(r.at)));
      tr.appendChild(el('td', '', r.name || r.group || '（已删除）'));
      tr.appendChild(el('td', '', r.net === 'lan' ? '内网' : r.net === 'wan' ? '外网' : '—'));
      tr.appendChild(el('td', 'mono-dim', r.ip));
      const ua = el('td', 'dim-ua', r.ua);
      if (r.ua_raw) ua.title = r.ua_raw;
      tr.appendChild(ua);
      log.appendChild(tr);
    });
    if (!d.recent.length) {
      const tr = el('tr');
      const td = el('td', 'dim', '还没有访问记录。打开首页点一张卡片就会出现在这里。');
      td.colSpan = 5;
      tr.appendChild(td);
      log.appendChild(tr);
    }
  }

  /* ---------- 退出 ---------- */

  async function doLogout() {
    try { await api('POST', '/api/auth/logout'); } catch (e) { /* ignore */ }
    location.href = '/';
  }
  // 侧边栏和手机抽屉各有一个退出入口，同一个动作
  ['btn-logout', 'btn-logout-2'].forEach((id) => {
    const b = document.getElementById(id);
    if (b) b.addEventListener('click', doLogout);
  });

  /* ---------- 侧边栏导航 ----------
     侧边栏和手机抽屉是同一套按钮（模板用 macro 生成两份），所以统一按
     .nav-item[data-tab] 绑定，不做 id 特判。 */

  const drawer = document.getElementById('drawer');

  function showPane(tab) {
    document.querySelectorAll('.pane').forEach((p) => {
      p.classList.toggle('active', p.id === 'pane-' + tab);
    });
    document.querySelectorAll('.nav-item[data-tab]').forEach((b) => {
      // aria-current 同时承担「选中态样式」和「屏幕阅读器当前位置」，不用两套标记
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
    // 统计每次进来都重算——数字会变，缓存没意义
    if (tab === 'visits') loadVisits();
    // 备份页同理：远端列表与流水都要现读
    if (tab === 'backup') loadS3();
    if (drawer && drawer.open) drawer.close();   // 手机上选完就收起
  }

  document.querySelectorAll('.rail-nav').forEach((nav) => {
    nav.addEventListener('click', (e) => {
      const btn = e.target.closest('.nav-item[data-tab]');
      if (btn) showPane(btn.dataset.tab);
    });
  });

  /* 折叠：宽度由 --rail-w 一个变量驱动，这里只负责切换根节点上的标记 */
  const RAIL_KEY = 'homedeck.rail';
  const railToggle = document.getElementById('rail-toggle');
  function applyRail(mode) {
    if (mode === 'collapsed') document.documentElement.dataset.rail = 'collapsed';
    else delete document.documentElement.dataset.rail;
    if (railToggle) railToggle.setAttribute('aria-expanded', String(mode !== 'collapsed'));
  }
  if (railToggle) {
    let savedRail = '';
    try { savedRail = localStorage.getItem(RAIL_KEY) || ''; } catch (e) { savedRail = ''; }
    applyRail(savedRail === 'collapsed' ? 'collapsed' : 'expanded');
    railToggle.addEventListener('click', () => {
      const collapsed = document.documentElement.dataset.rail === 'collapsed';
      const next = collapsed ? 'expanded' : 'collapsed';
      applyRail(next);
      try { localStorage.setItem(RAIL_KEY, next); } catch (e) { /* 隐私模式忽略 */ }
    });
  }

  /* 手机抽屉：原生 <dialog> 白拿焦点陷阱、Esc 关闭和滚动锁，
     手写 body overflow 反而会让 iOS 关闭后跳回页顶。 */
  if (drawer) {
    document.querySelectorAll('.pane-head').forEach((head) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pane-burger';
      btn.setAttribute('aria-label', '打开导航');
      btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" '
        + 'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">'
        + '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>';
      btn.addEventListener('click', () => drawer.showModal());
      head.insertBefore(btn, head.firstChild);
    });
    const closeBtn = document.getElementById('drawer-close');
    if (closeBtn) closeBtn.addEventListener('click', () => drawer.close());
    // 点遮罩关闭：事件目标就是 dialog 自身时，说明点在 backdrop 上
    drawer.addEventListener('click', (e) => { if (e.target === drawer) drawer.close(); });
  }

  /* 徽标：卡片数 / 图标数。只给这两项——统计和日志的数字没有决策价值。
     增删后必须同步，否则侧边栏会长期显示过期数字，比样式错位更像 bug。 */
  function syncBadges() {
    const put = (name, n) => {
      document.querySelectorAll('.nav-badge[data-badge="' + name + '"]').forEach((b) => {
        if (!n) { b.hidden = true; b.textContent = ''; b.removeAttribute('aria-label'); return; }
        b.hidden = false;
        b.textContent = n > 999 ? '999+' : String(n);
        b.setAttribute('aria-label', n + ' 项');
      });
    };
    put('cards', (state.items || []).length);
    put('icons', (state.icons || []).length);
  }

  load().catch((ex) => {
    console.error(ex);
    if (String(ex.message).indexOf('401') !== -1) location.href = '/login';
  });
})();
