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

  /* ---------- 搜索范围：本站 / 百度 / 谷歌 ----------
     本站 = 过滤本页面板；百度 / 谷歌 = 回车直接开新标签搜索。
     选择记在 localStorage，下次进来还是上次那个。 */

  const ENGINES = [
    { id: 'local', name: '本站', hint: '过滤本页', placeholder: '搜索本站服务', url: '' },
    { id: 'baidu', name: '百度', hint: '回车搜索', placeholder: '百度搜索…', url: 'https://www.baidu.com/s?wd=' },
    { id: 'google', name: '谷歌', hint: '需能访问', placeholder: '谷歌搜索…', url: 'https://www.google.com/search?q=' }
  ];
  const ENGINE_KEY = 'homedeck.engine';
  const engineBtn = document.getElementById('engine-btn');
  const engineName = document.getElementById('engine-name');
  const engineMenu = document.getElementById('engine-menu');
  let engine = ENGINES[0];

  function renderEngineMenu() {
    if (!engineMenu) return;
    ENGINES.forEach((e) => {
      const li = document.createElement('li');
      li.dataset.id = e.id;
      li.setAttribute('role', 'option');
      li.tabIndex = 0;

      const label = document.createElement('span');
      label.textContent = e.name;
      const right = document.createElement('span');
      right.className = 'engine-hint';
      const tick = document.createElement('span');
      tick.className = 'engine-tick';
      tick.textContent = '✓';
      right.appendChild(tick);
      if (e.hint) right.appendChild(document.createTextNode(' ' + e.hint));
      li.appendChild(label);
      li.appendChild(right);

      li.addEventListener('click', () => {
        setEngine(e.id);
        closeEngineMenu();
        if (input) input.focus();
      });
      li.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          setEngine(e.id);
          closeEngineMenu();
          if (input) input.focus();
        }
      });
      engineMenu.appendChild(li);
    });
  }

  function closeEngineMenu() {
    if (!engineMenu || engineMenu.hidden) return;
    engineMenu.hidden = true;
    if (engineBtn) engineBtn.setAttribute('aria-expanded', 'false');
  }

  function openEngineMenu() {
    if (!engineMenu) return;
    engineMenu.hidden = false;
    if (engineBtn) engineBtn.setAttribute('aria-expanded', 'true');
    const cur = engineMenu.querySelector('li[aria-selected="true"]');
    if (cur) cur.focus();
  }

  function setEngine(id) {
    engine = ENGINES.filter((e) => e.id === id)[0] || ENGINES[0];
    if (engineName) engineName.textContent = engine.name;
    if (input) input.placeholder = engine.placeholder;
    if (engineMenu) {
      Array.prototype.forEach.call(engineMenu.children, (li) => {
        li.setAttribute('aria-selected', String(li.dataset.id === engine.id));
      });
    }
    try { localStorage.setItem(ENGINE_KEY, engine.id); } catch (err) { /* 隐私模式忽略 */ }
    applyFilter();
  }

  function runEngineSearch() {
    if (!input) return;
    const q = (input.value || '').trim();
    if (!q) { input.focus(); return; }
    const target = engine.url ? engine : ENGINES[1];
    window.open(target.url + encodeURIComponent(q), '_blank', 'noopener,noreferrer');
  }

  if (engineBtn) {
    renderEngineMenu();
    engineBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (engineMenu && engineMenu.hidden) openEngineMenu();
      else closeEngineMenu();
    });
    document.addEventListener('click', (e) => {
      if (engineMenu && !engineMenu.hidden && !engineMenu.contains(e.target) && e.target !== engineBtn) {
        closeEngineMenu();
      }
    });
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
    // 只要链接卡：时钟卡没有 href，也不可聚焦，混进键盘导航会让焦点停住不动
    return Array.from(document.querySelectorAll('a.card')).filter(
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
        if (engineMenu && !engineMenu.hidden) {
          closeEngineMenu();
          return;
        }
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

  /* ---------- 头部时钟（参考 Sun-Panel 的首页时钟） ---------- */

  let clockTimer = 0;

  function tickClock() {
    if (!clockEl) return;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const next = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds());
    if (clockEl.textContent !== next) clockEl.textContent = next;
    clockEl.dateTime = now.toISOString();
    clockEl.title = now.toLocaleDateString('zh-CN', {
      year: 'numeric', month: 'long', day: 'numeric', weekday: 'long'
    });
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

  /* ---------- 时钟卡 ----------
     数字钟和表盘共用一条定时器。刷新方式按「有没有人要平滑秒针」二选一：
     有就 requestAnimationFrame，没有就对齐到下一个整秒——用 setInterval(1000)
     会在整秒边界漂移，秒数跳得忽快忽慢，肉眼能看出来。
     页面切到后台就停表，切回来再对一次，别让后台标签页空转。 */

  const clockCards = Array.from(document.querySelectorAll('[data-clock]'));

  if (clockCards.length) startClocks();

  function startClocks() {
    // 定时器变量留在闭包里：顶栏那个小时钟已经占用了 clockTimer 这个名字
    let clockTimer = 0;
    let clockFrame = 0;

    const pad = (n) => String(n).padStart(2, '0');
    const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const zhDate = new Intl.DateTimeFormat('zh-CN', {
      month: 'long', day: 'numeric', weekday: 'long',
    });

    const digital = clockCards.filter((el) => el.dataset.clock === 'digital');
    const analog = clockCards.filter((el) => el.dataset.clock === 'analog');
    /* 只要有一块表盘要平滑秒针，整页就走动画帧（表盘和数字钟都跟着刷）。
       但系统开了「减少动效」就不许扫秒——这是无障碍偏好，不是偏好设置里的开关。 */
    const reduceMotion = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const smooth = !reduceMotion && analog.some((el) => el.dataset.smooth === '1');

    // 写进去的值先比一次：数字钟每秒要写 4 个格子，无变化就不碰 DOM
    const painted = new WeakMap();
    function setText(node, value) {
      if (!node || painted.get(node) === value) return;
      painted.set(node, value);
      node.textContent = value;
    }

    /* 像素体和等宽体都没有中文字形，配中文日期会掉进 fallback 字体，字形直接崩。
       Atlas 的解法是按风格分派：手写风走中文，其余走 `MM-DD SUN`。 */
    function paintDigital(el, now) {
      const hour = now.getHours();
      const is12 = !!el.querySelector('[data-part="period"]');
      setText(el.querySelector('[data-part="hour"]'), pad(is12 ? hour % 12 || 12 : hour));
      setText(el.querySelector('[data-part="minute"]'), pad(now.getMinutes()));
      setText(el.querySelector('[data-part="second"]'), pad(now.getSeconds()));
      setText(el.querySelector('[data-part="period"]'), hour < 12 ? 'AM' : 'PM');

      const dateEl = el.querySelector('[data-part="date"]');
      if (dateEl) {
        setText(
          dateEl,
          el.classList.contains('clock--handwritten')
            ? zhDate.format(now)
            : pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + WEEKDAYS[now.getDay()],
        );
      }

      el.dateTime = now.toISOString();
      el.setAttribute('aria-label', now.toLocaleString('zh-CN'));
    }

    function paintAnalog(el, now) {
      const hour = now.getHours() % 12;
      const minute = now.getMinutes();
      const second = smooth ? now.getSeconds() + now.getMilliseconds() / 1000 : now.getSeconds();
      // 时针跟着分钟走、分针跟着秒走，指针才是连续推进的，不会整点猛跳一下
      const angles = {
        hour: hour * 30 + minute * 0.5,
        minute: minute * 6 + now.getSeconds() * 0.1,
        second: second * 6,
      };
      for (const [hand, angle] of Object.entries(angles)) {
        const node = el.querySelector('[data-hand="' + hand + '"]');
        if (node) node.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' 50 50)');
      }
    }

    function paint() {
      const now = new Date();
      for (const el of digital) paintDigital(el, now);
      for (const el of analog) paintAnalog(el, now);
    }

    function stop() {
      if (clockTimer) { clearTimeout(clockTimer); clockTimer = 0; }
      if (clockFrame) { cancelAnimationFrame(clockFrame); clockFrame = 0; }
    }

    function tick() {
      paint();
      if (smooth) {
        clockFrame = requestAnimationFrame(tick);
      } else {
        clockTimer = setTimeout(tick, 1000 - (Date.now() % 1000));
      }
    }

    stop();
    tick();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
      else { stop(); tick(); }
    });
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