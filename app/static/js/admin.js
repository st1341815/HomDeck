/* HomDeck 管理台：原生 JS，无框架、无外链。 */
(function () {
  'use strict';

  const state = { groups: [], items: [], icons: [], settings: {}, selected: null };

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
    if (!res.ok) throw new Error(data.error || data.detail || '请求失败(' + res.status + ')');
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
    state.settings = data.settings;
    if (state.selected === null && state.groups.length) state.selected = state.groups[0].id;
    renderGroups();
    renderItems();
    renderIcons();
    renderBackground();
    fillSettings();
    renderAudit(data.audit);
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
      const isClock = it.kind === 'clock';
      row.appendChild(el('span', 'gdrag', '⠿'));
      row.appendChild(iconNode(isClock ? (it.config.mode === 'analog' ? '🕰️' : '🕐') : it.icon));
      const meta = el('div', 'meta');
      meta.appendChild(el('div', 'iname', it.name));
      const url = it.url_lan || it.url_wan || '';
      meta.appendChild(el('div', 'iurl', isClock
        ? '时钟 · ' + (it.config.mode === 'analog' ? '表盘' : '数字')
        : url));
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
    // 时钟参数那些字段不进 FormData，name 传 null 时必须真的不设——
    // 直接赋值会把 name 写成字符串 "null"，submit 时就多出一个脏字段
    if (name) input.name = name;
    wrap.appendChild(input);
    if (o.hint) wrap.appendChild(el('span', 'hint', o.hint));
    return wrap;
  }

  /** 复选框：.field.check 已经是横排布局（见 app.css），不用另做样式 */
  function checkField(label, checked) {
    const wrap = el('label', 'field check');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !!checked;
    wrap.appendChild(box);
    wrap.appendChild(el('span', null, label));
    return { wrap, box };
  }

  function openItemDialog(item) {
    editing = item || null;
    dlgTitle.textContent = item ? '编辑卡片' : '新增卡片';
    dlgBody.innerHTML = '';
    const gOptions = state.groups.map((g) => [String(g.id), g.name]);
    let kind = (item && item.kind) || 'link';
    const cfgIn = (item && item.config) || {};
    let clock = Object.assign({
      mode: 'digital', variant: 'pixel', show_seconds: false, show_date: true,
      hour24: true, accent: '', smooth_seconds: false, show_numbers: false, bg_opacity: 100,
    }, cfgIn);

    dlgBody.appendChild(field('类型', 'kind', kind, {
      type: 'select',
      options: [['link', '链接卡片'], ['clock', '时钟']],
    }));
    dlgBody.appendChild(field('名称', 'name', item ? item.name : '', { maxlength: 60 }));
    dlgBody.appendChild(field('分组', 'group_id', item ? item.group_id : (state.selected || ''), { type: 'select', options: gOptions }));

    /* 链接与时钟的字段各放一个盒子，切换类型只改 hidden——
       重建 DOM 会把已经填了一半的地址和图标清空，那种「切一下就白填」很恼人。 */
    const linkBox = el('div', 'wide field-stack');
    const clockBox = el('div', 'wide field-stack');
    dlgBody.appendChild(linkBox);
    dlgBody.appendChild(clockBox);

    const urlLanField = field('内网地址', 'url_lan', item ? item.url_lan : '', { wide: true, placeholder: 'http://192.168.1.10:8090' });
    linkBox.appendChild(urlLanField);
    linkBox.appendChild(field('外网地址', 'url_wan', item ? item.url_wan : '', { wide: true, placeholder: 'https://home.example.com' }));
    /* 图标：可以手填 emoji / /i/xxx.webp，也可以直接"从网址获取"。
       新增卡片时，地址填完停手 900ms 就自动抓一次——这是用户要的一步到位。 */
    const iconField = field('图标（emoji 或 /i/xxx.webp）', 'icon', item ? item.icon : '', { wide: true });
    const iconInput = iconField.querySelector('input');
    linkBox.appendChild(iconField);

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
    linkBox.appendChild(iconBar);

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
    linkBox.appendChild(picker);
    linkBox.appendChild(field('描述', 'description', item ? item.description : '', { wide: true, maxlength: 200 }));
    linkBox.appendChild(field('打开方式', 'target', item ? item.target : '_blank', {
      type: 'select',
      options: [['_blank', '新标签页'], ['_self', '当前页']],
    }));

    /* ---------- 时钟参数（复刻 Atlas 的两块时钟） ---------- */
    const modeField = field('形态', null, clock.mode, {
      type: 'select',
      options: [['digital', '数字钟'], ['analog', '表盘（占两列）']],
    });
    const modeSel = modeField.querySelector('select');
    clockBox.appendChild(modeField);

    /* 数字钟：三种字体风格，对应 Atlas 的 pixel / handwritten / jetbrains */
    const digitalBox = el('div', 'wide field-stack');
    const variantField = field('字体风格', null, clock.variant, {
      type: 'select',
      options: [
        ['pixel', '像素（Press Start 2P）'],
        ['handwritten', '手写（系统楷体）'],
        ['jetbrains', '等宽（JetBrains Mono）'],
      ],
    });
    digitalBox.appendChild(variantField);
    const secDigital = checkField('显示秒', clock.show_seconds);
    const dateDigital = checkField('显示日期', clock.show_date);
    const hour24Digital = checkField('24 小时制', clock.hour24);
    digitalBox.appendChild(secDigital.wrap);
    digitalBox.appendChild(dateDigital.wrap);
    digitalBox.appendChild(hour24Digital.wrap);
    clockBox.appendChild(digitalBox);

    /* 表盘 */
    const analogBox = el('div', 'wide field-stack');
    const secAnalog = checkField('显示秒针', clock.show_seconds);
    const smoothAnalog = checkField('秒针平滑扫动', clock.smooth_seconds);
    const numbersAnalog = checkField('显示表盘数字', clock.show_numbers);
    analogBox.appendChild(secAnalog.wrap);
    analogBox.appendChild(smoothAnalog.wrap);
    analogBox.appendChild(numbersAnalog.wrap);
    clockBox.appendChild(analogBox);

    const accentField = field('强调色（秒针 / 数字，留空跟随主题）', null, clock.accent, {
      placeholder: '#e2574c', wide: true,
    });
    const accentInput = accentField.querySelector('input');
    clockBox.appendChild(accentField);

    const bgField = field('表盘底色不透明度（0–100，越低越透壁纸）', null, String(clock.bg_opacity), {});
    const bgInput = bgField.querySelector('input');
    bgInput.type = 'number';
    bgInput.min = '0';
    bgInput.max = '100';
    clockBox.appendChild(bgField);

    function syncClockMode() {
      const mode = modeSel.value;
      digitalBox.hidden = mode !== 'digital';
      analogBox.hidden = mode !== 'analog';
      bgField.hidden = mode !== 'analog';
    }
    modeSel.addEventListener('change', syncClockMode);
    syncClockMode();

    function syncKind() {
      linkBox.hidden = kind === 'clock';
      clockBox.hidden = kind !== 'clock';
      const nameInput = dlgBody.querySelector('input[name="name"]');
      if (nameInput) {
        nameInput.placeholder = kind === 'clock' ? '时钟（只用于搜索，不上屏）' : '';
      }
    }
    const kindSel = dlgBody.querySelector('select[name="kind"]');
    kindSel.addEventListener('change', () => {
      kind = kindSel.value;
      syncKind();
    });
    syncKind();

    /* submit 时把时钟参数读出来挂在 dlg 上，dlgForm 那边只管链接字段 */
    dlg._clockConfig = () => {
      if (kind !== 'clock') return null;
      const mode = modeSel.value;
      const accent = (accentInput.value || '').trim();
      const bg = Number(bgInput.value);
      return {
        mode,
        variant: variantField.querySelector('select').value,
        show_seconds: mode === 'analog' ? secAnalog.box.checked : secDigital.box.checked,
        show_date: dateDigital.box.checked,
        hour24: hour24Digital.box.checked,
        accent,
        smooth_seconds: smoothAnalog.box.checked,
        show_numbers: numbersAnalog.box.checked,
        bg_opacity: Number.isFinite(bg) ? Math.min(100, Math.max(0, bg)) : 100,
      };
    };

    dlg.showModal();
  }

  dlgForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(dlgForm);
    const body = Object.fromEntries(fd.entries());
    body.group_id = Number(body.group_id);
    const cfg = dlg._clockConfig ? dlg._clockConfig() : null;
    if (cfg) {
      body.kind = 'clock';
      body.config = cfg;
    } else {
      body.kind = 'link';
    }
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

  /* ---------- 首页壁纸 ---------- */

  function renderBackground() {
    const img = document.getElementById('bg-preview');
    const empty = document.getElementById('bg-empty');
    const clear = document.getElementById('bg-clear');
    const name = state.settings.background || '';
    if (name) {
      img.src = '/bg/' + name;
      img.hidden = false;
      empty.hidden = true;
      clear.hidden = false;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      empty.hidden = false;
      clear.hidden = true;
    }
  }

  const bgFile = document.getElementById('bg-file');

  bgFile.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      alert('图片不能超过 8 MB，先压一下再传。');
      e.target.value = '';
      return;
    }
    const label = bgFile.parentElement;
    const txt = label.firstChild;
    const old = txt.nodeValue;
    txt.nodeValue = '上传中…';
    label.classList.add('busy');
    const fd = new FormData();
    fd.append('file', file);
    try {
      await api('POST', '/api/admin/background', fd);
      await load();
    } catch (ex) {
      alert(ex.message);
    } finally {
      txt.nodeValue = old;
      label.classList.remove('busy');
      e.target.value = '';
    }
  });

  document.getElementById('bg-clear').addEventListener('click', async () => {
    if (!confirm('清除后会删掉壁纸文件，首页回到纯色背景。继续？')) return;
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
    paintRanges();
  }

  /* 滑块旁边的数值：拖的时候实时跟手，加载时也要先把初始值画出来 */
  function paintRanges() {
    document.querySelectorAll('#settings-form input[type="range"]').forEach((input) => {
      const out = document.getElementById(input.name + '-val');
      if (out) out.textContent = input.value;
    });
  }

  document.getElementById('settings-form').addEventListener('input', (e) => {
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

  document.getElementById('btn-logout').addEventListener('click', async () => {
    try { await api('POST', '/api/auth/logout'); } catch (e) { /* ignore */ }
    location.href = '/';
  });

  /* ---------- Tab ---------- */

  document.getElementById('tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === btn));
    document.querySelectorAll('.pane').forEach((p) => {
      p.classList.toggle('active', p.id === 'pane-' + btn.dataset.tab);
    });
    // 统计每次进来都重算——数字会变，缓存没意义
    if (btn.dataset.tab === 'visits') loadVisits();
    // 备份页同理：远端列表与流水都要现读
    if (btn.dataset.tab === 'backup') loadS3();
  });

  load().catch((ex) => {
    console.error(ex);
    if (String(ex.message).indexOf('401') !== -1) location.href = '/login';
  });
})();
