/* HomDeck 面板：搜索过滤/高亮 + 键盘导航。零依赖、零外链。 */
(function () {
  'use strict';

  const clockEl = document.getElementById('clock');
  const input = document.getElementById('search');
  const countEl = document.getElementById('search-count');
  const noHit = document.getElementById('no-hit');
  const groups = Array.from(document.querySelectorAll('.group'));

  /* 当前查询词：引擎块在 setEngine() 里会立刻调用 applyFilter()，
     所以这个变量必须声明在引擎块之前（否则 TDZ 报错）。 */
  let query = '';

  /* ---------- 搜索范围：本站 + 后台配的外部引擎 ----------
     本站 = 过滤本页面板，固定第一位，不可配置；
     外部引擎由管理台下发（#engine-data 里的 JSON），这里只负责渲染。
     选择记在 localStorage，下次进来还是上次那个。 */

  function loadEngines() {
    const local = { id: 'local', name: '本站', hint: '过滤本页', placeholder: '搜索本站服务', url: '' };
    let ext = [];
    const node = document.getElementById('engine-data');
    if (node) {
      try { ext = JSON.parse(node.textContent) || []; } catch (err) { ext = []; }
    }
    if (!Array.isArray(ext)) ext = [];
    // id 用 e0/e1… 而不是名字：名字是给人看的，可能重名、可能带空格和 emoji，
    // 不适合当 localStorage 的键。改配置导致 id 漂移时 setEngine 会退回本站。
    const list = ext
      .filter((e) => e && e.name && e.url)
      .map((e, i) => ({
        id: 'e' + i,
        name: String(e.name),
        hint: String(e.hint || ''),
        placeholder: String(e.name) + '搜索…',
        url: String(e.url)
      }));
    return [local].concat(list);
  }

  const ENGINES = loadEngines();
  const ENGINE_KEY = 'homedeck.engine';
  const engineSeg = document.getElementById('engine-seg');
  let engine = ENGINES[0];

  /* 分段按钮：每个引擎一个 button，选中态用 aria-checked。
     比下拉少一次点击，也让"当前在搜哪儿"一眼可见。 */
  function renderEngines() {
    if (!engineSeg) return;
    engineSeg.textContent = '';
    ENGINES.forEach((e) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.id = e.id;
      btn.textContent = e.name;
      // 提示语（比如"需能访问"）放在 title 里，不占按钮宽度——
      // 一排按钮里塞提示会把搜索条撑爆
      btn.title = e.hint ? e.name + ' · ' + e.hint : e.name;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.addEventListener('click', () => {
        setEngine(e.id);
        if (input) input.focus();
      });
      engineSeg.appendChild(btn);
    });
  }

  function setEngine(id) {
    engine = ENGINES.filter((e) => e.id === id)[0] || ENGINES[0];
    if (input) input.placeholder = engine.placeholder;
    if (engineSeg) {
      Array.prototype.forEach.call(engineSeg.children, (btn) => {
        btn.setAttribute('aria-checked', String(btn.dataset.id === engine.id));
      });
      // 引擎多到要横向滚动时，把选中项滚进视野——否则刷新后看不到自己选的是哪个。
      // 不用 scrollIntoView：它会把整个页面一起滚，这里只该动容器。
      const cur = engineSeg.querySelector('[aria-checked="true"]');
      if (cur) {
        const left = cur.offsetLeft - 4;
        const right = left + cur.offsetWidth + 8;
        if (left < engineSeg.scrollLeft) engineSeg.scrollLeft = left;
        else if (right > engineSeg.scrollLeft + engineSeg.clientWidth) {
          engineSeg.scrollLeft = right - engineSeg.clientWidth;
        }
      }
    }
    try { localStorage.setItem(ENGINE_KEY, engine.id); } catch (err) { /* 隐私模式忽略 */ }
    applyFilter();
  }

  /* 只在用户明确挑了外部引擎时搜网页；本站模式下的 Ctrl/⌘+Enter 借用第一个
     外部引擎（原来写死 ENGINES[1]，现在外部引擎可能一个都没配，得判空）。 */
  function runEngineSearch() {
    if (!input) return;
    const q = (input.value || '').trim();
    if (!q) { input.focus(); return; }
    const target = engine.url ? engine : ENGINES.filter((e) => e.url)[0];
    if (!target) return;
    window.open(target.url + encodeURIComponent(q), '_blank', 'noopener,noreferrer');
  }

  if (engineSeg) {
    renderEngines();
    let saved = '';
    try { saved = localStorage.getItem(ENGINE_KEY) || ''; } catch (err) { saved = ''; }
    setEngine(saved || 'local');
  }

  /* ---------- 搜索过滤 + 高亮 ---------- */

  function paint(node, q) {
    const raw = node.dataset.raw !== undefined ? node.dataset.raw : node.textContent;
    node.dataset.raw = raw;
    if (!q) {
      node.textContent = raw;
      return;
    }
    const idx = raw.toLowerCase().indexOf(q);
    if (idx === -1) {
      node.textContent = raw;
      return;
    }
    node.textContent = '';
    node.appendChild(document.createTextNode(raw.slice(0, idx)));
    const mark = document.createElement('mark');
    mark.textContent = raw.slice(idx, idx + q.length);
    node.appendChild(mark);
    node.appendChild(document.createTextNode(raw.slice(idx + q.length)));
  }

  function applyFilter() {
    // 引擎模式下不做本地过滤：输入框里是要送出去的查询词，不是筛选条件
    const q = engine.url ? '' : query.trim().toLowerCase();
    let total = 0;
    let shown = 0;
    groups.forEach((g) => {
      const cards = Array.from(g.querySelectorAll('.card'));
      let hit = 0;
      cards.forEach((c) => {
        total++;
        const name = c.dataset.name || '';
        const desc = c.dataset.desc || '';
        const ok = !q || (name + ' ' + desc).toLowerCase().indexOf(q) !== -1;
        c.classList.toggle('is-hidden', !ok);
        if (ok) {
          hit++;
          shown++;
        }
        const nameEl = c.querySelector('.card-name');
        if (nameEl) paint(nameEl, q);
      });
      g.classList.toggle('is-hidden', q !== '' && hit === 0);
      const cnt = g.querySelector('.count');
      if (cnt) cnt.textContent = q ? String(hit) : String(cards.length);
    });
    if (countEl) {
      if (engine.url) {
        countEl.hidden = !query.trim();
        countEl.textContent = '⏎ ' + engine.name;
      } else if (q) {
        countEl.hidden = false;
        countEl.textContent = shown + '/' + total;
      } else {
        countEl.hidden = true;
      }
    }
    if (noHit) noHit.hidden = !(q && shown === 0);
  }

  function visibleCards() {
    return Array.from(document.querySelectorAll('.card')).filter(
      (c) => !c.classList.contains('is-hidden')
    );
  }

  /* ---------- 键盘导航 ---------- */

  function columnCount(card) {
    const grid = card ? card.closest('.grid') : document.querySelector('.grid');
    if (!grid) return 1;
    const tpl = getComputedStyle(grid).gridTemplateColumns || '';
    return Math.max(1, tpl.split(' ').filter(Boolean).length);
  }

  function focusCard(card) {
    if (!card) return;
    card.focus();
    card.scrollIntoView({ block: 'nearest' });
  }

  if (input) {
    input.addEventListener('input', () => {
      query = input.value || '';
      applyFilter();
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || e.target.isContentEditable;

      // / 或 ⌘K / Ctrl+K 聚焦搜索
      if ((e.key === '/' && !typing) || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        input.focus();
        input.select();
        return;
      }

      if (e.key === 'Escape' && document.activeElement === input) {
        input.value = '';
        query = '';
        applyFilter();
        input.blur();
        return;
      }

      // 搜索框里的键
      if (document.activeElement === input) {
        if (e.key === 'Enter') {
          e.preventDefault();
          // 百度/谷歌模式：回车直接搜；本站模式：Ctrl/⌘+Enter 也算"搜网页"，用百度
          if (engine.url) runEngineSearch();
          else if (e.metaKey || e.ctrlKey) runEngineSearch();
          else {
            const first = visibleCards()[0];
            if (first) focusCard(first);
          }
          return;
        }
        if (e.key === 'ArrowDown' && !engine.url) {
          const first = visibleCards()[0];
          if (first) {
            e.preventDefault();
            focusCard(first);
          }
        }
        return;
      }

      const cur = document.activeElement && document.activeElement.closest
        ? document.activeElement.closest('.card')
        : null;
      if (!cur) return;

      const cards = visibleCards();
      const idx = cards.indexOf(cur);
      if (idx === -1) return;
      const cols = columnCount(cur);
      let next = -1;

      if (e.key === 'ArrowRight') next = idx + 1;
      else if (e.key === 'ArrowLeft') next = idx - 1;
      else if (e.key === 'ArrowDown') next = idx + cols;
      else if (e.key === 'ArrowUp') {
        if (idx - cols < 0) {
          e.preventDefault();
          input.focus();
          input.select();
          return;
        }
        next = idx - cols;
      } else if (e.key === 'Escape') {
        e.preventDefault();
        input.focus();
        return;
      } else {
        return;
      }

      if (next >= 0 && next < cards.length) {
        e.preventDefault();
        focusCard(cards[next]);
      }
    });
  }

  /* ---------- 访问统计埋点 ----------
     卡片是普通 <a href>，跳转交给浏览器；这里只旁听，绝不 preventDefault，
     否则新标签打开、中键、键盘 Enter 全会被破坏。
     sendBeacon 是唯一能在「页面已经在卸载」时稳稳发出去的通道；
     fetch+keepalive 只作老浏览器兜底。 */

  function trackOpen(card) {
    const id = Number(card.dataset.id);
    if (!id) return;
    const payload = JSON.stringify({ id: id });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/visit', new Blob([payload], { type: 'application/json' }));
        return;
      }
    } catch (e) {
      /* 落到 fetch */
    }
    fetch('/api/visit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true
    }).catch(() => {});
  }

  document.addEventListener('click', (e) => {
    const card = e.target && e.target.closest ? e.target.closest('.card') : null;
    if (card) trackOpen(card);
  });

  document.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return; // 只统计中键新标签；右键菜单不算打开
    const card = e.target && e.target.closest ? e.target.closest('.card') : null;
    if (card) trackOpen(card);
  });

  /* ---------- 时钟：顶栏一行 + 首页居中大字 ----------
     两个时钟共用一个定时器，各自只在自己存在时才写 DOM。 */

  const heroEl = document.getElementById('hero-clock');
  const heroParts = heroEl
    ? {
        hour: heroEl.querySelector('[data-part="hour"]'),
        minute: heroEl.querySelector('[data-part="minute"]'),
        second: heroEl.querySelector('[data-part="second"]'),
        date: heroEl.querySelector('[data-part="date"]'),
      }
    : null;
  const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  let clockTimer = 0;

  // 写之前先比一次：数字钟每秒要写 4 个格子，值没变就不碰 DOM
  function put(node, value) {
    if (node && node.textContent !== value) node.textContent = value;
  }

  function tickClock() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');

    if (clockEl) {
      const next = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
      if (clockEl.textContent !== next) clockEl.textContent = next;
      clockEl.dateTime = now.toISOString();
      clockEl.title = now.toLocaleDateString('zh-CN', {
        year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
      });
    }

    if (heroParts) {
      put(heroParts.hour, pad(now.getHours()));
      put(heroParts.minute, pad(now.getMinutes()));
      put(heroParts.second, pad(now.getSeconds()));
      // 日期用 ASCII（MM-DD TUE）：JetBrains Mono 没有中文字形，配中文会掉进 fallback 字体
      put(heroParts.date, pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + WEEKDAYS[now.getDay()]);
      heroEl.dateTime = now.toISOString();
      heroEl.setAttribute('aria-label', now.toLocaleString('zh-CN'));
    }
    // 对齐到下一个整秒再跑，而不是死等 1000ms：固定间隔会累积漂移，
    // 表现为偶尔跳一秒或同一秒停两拍。用余数反算延迟，秒数永远踩在整秒边界
    // （标签页在后台被节流后恢复也能立刻对上当前秒）。
    clearTimeout(clockTimer);
    clockTimer = setTimeout(tickClock, 1000 - (Date.now() % 1000));
  }

  tickClock();

  /* ---------- 服务探活 ----------
     首屏渲染完才发请求：探测最坏要 1.5 秒，抢在图标前面只会让页面显得更慢。
     结果只画角标，请求失败就什么都不显示——探活是锦上添花，不能影响面板本身。

     语义要清楚：这是「面板所在设备能不能连上这个地址」，不是「你当前这台手机
     能不能连上」。所以外网域名从家里探测可能失败（NAT 回环不走），属于正常现象。 */

  function paintProbe(results) {
    document.querySelectorAll('.card[data-id]').forEach((card) => {
      const res = results[card.dataset.id];
      if (!res || res.state === 'skip') return;
      const badge = card.querySelector('.card-probe');
      if (!badge) return;

      badge.hidden = false;
      badge.dataset.state = res.state;
      card.classList.add('has-probe');

      const text = badge.querySelector('.card-probe-text');

      if (res.state === 'online') {
        if (text) text.textContent = res.latency_ms + 'ms';
        card.classList.remove('has-probe-warn');
        return;
      }

      const timeout = res.reason === 'timeout';
      if (text) text.textContent = timeout ? '超时' : '不可达';
      badge.title = timeout ? '探测超时（1.5 秒内没连上）' : '无法连接（拒绝连接或域名解析失败）';
      card.classList.add('has-probe-warn');
    });
  }

  function loadProbe() {
    if (!document.querySelector('.card[data-id]')) return;
    fetch('/api/probe', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !data.results) return;
        paintProbe(data.results);
      })
      .catch(() => { /* 静默：探活失败不是面板的错 */ });
  }

  // 空闲时再问，避免和首屏图标抢带宽；没有 requestIdleCallback 的老浏览器给个短延迟
  if ('requestIdleCallback' in window) {
    requestIdleCallback(loadProbe, { timeout: 1500 });
  } else {
    setTimeout(loadProbe, 400);
  }

  /* ---------- 启动 ---------- */

  applyFilter();

  // 图标加载失败时退回首字母，不显示裂图
  document.querySelectorAll('.card-icon img').forEach((img) => {
    img.addEventListener('error', () => {
      const box = img.parentElement;
      const card = img.closest('.card');
      const initial = (card && card.dataset.name ? card.dataset.name.trim().slice(0, 1) : '?').toUpperCase();
      box.classList.add('is-text');
      box.textContent = initial;
    });
  });
})();