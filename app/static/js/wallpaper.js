/* HomDeck 首页壁纸轮播。

   两层照片壁纸（.wall-layer）叠着：换图时把下一张铺到「后面那层」，
   再把它抬到前面淡入；旧层保持不透明垫在下面。
   任意时刻都有一层是满的，所以交叉淡入的中间不会透出背景色。

   单独成文件的原因：这段逻辑不碰别的 DOM，可以用假元素在 node 里跑状态机，
   不必为了验证「5 秒后有没有换图」去开一个真浏览器。 */
(function () {
  'use strict';

  // 与 app.css 的 --wall-fade 保持一致；留 120ms 余量再收旧层
  const FADE_MS = 1400;

  function init(root, opts) {
    const o = opts || {};
    const doc = o.doc || document;
    const setIntervalFn = o.setInterval || setInterval;
    const clearIntervalFn = o.clearInterval || clearInterval;
    const setTimeoutFn = o.setTimeout || setTimeout;
    const Img = o.Image || (typeof Image !== 'undefined' ? Image : null);
    if (!root) return null;

    const layers = Array.from(root.querySelectorAll('.wall-layer'));

    let names = [];
    const node = doc.getElementById('bg-data');
    if (node) {
      try { names = JSON.parse(node.textContent) || []; } catch (err) { names = []; }
    }
    // 一张都不用轮播，保持模板的静态壁纸
    if (!Array.isArray(names) || names.length < 2) return null;
    if (layers.length < 2) return null;
    // 自动轮播的开关：关掉轮播或系统要求减少动效时不自动换，
    // 但控制句柄仍然返回——首页的「切换背景」按钮要能手动翻。
    const reduce = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const auto = root.dataset.bgRotate === '1' && !reduce;

    const urls = names.map((n) => '/bg/' + encodeURIComponent(n));
    const secs = Math.max(5, parseInt(root.dataset.bgInterval, 10) || 30);

    let idx = 0;    // 正在显示的图在 urls 里的下标
    let front = 0;  // 正在前面的元素在 layers 里的下标
    let timer = null;

    // 预热到浏览器缓存：第一次切换才不会闪白
    if (Img) urls.forEach((u) => { const im = new Img(); im.src = u; });

    layers[front].classList.add('is-on');
    layers[front].style.zIndex = '-1';
    layers[1 - front].style.zIndex = '-2';

    function step() {
      const next = (idx + 1) % urls.length;
      const incoming = layers[1 - front];
      const outgoing = layers[front];
      incoming.style.backgroundImage = 'url("' + urls[next] + '")';
      // 强制一次重排：换图和改透明度如果在同一帧提交，有的浏览器会跳过动画
      void incoming.offsetWidth;
      incoming.style.zIndex = '-1';
      outgoing.style.zIndex = '-2';
      incoming.classList.add('is-on');
      front = 1 - front;
      idx = next;
      // 淡入结束后把旧层收掉：这时它被完全遮住，透明度变化看不见。
      // 用闭包里的 front 判断期间有没有又切过，避免误伤新前台。
      setTimeoutFn(() => {
        if (layers[1 - front] === outgoing) outgoing.classList.remove('is-on');
      }, FADE_MS + 120);
    }

    function start() {
      if (!auto || timer) return;
      timer = setIntervalFn(step, secs * 1000);
    }

    function stop() {
      if (timer) { clearIntervalFn(timer); timer = null; }
    }

    // 手动切下一张：顺序循环；自动轮播开着时重新计时，
    // 避免刚点完马上又被定时器切走。
    function next() {
      step();
      if (auto && timer) { stop(); start(); }
    }

    // 切到后台标签页就停：省电，回来也不会一次跳好几张
    doc.addEventListener('visibilitychange', () => {
      if (!auto) return;
      if (doc.hidden) stop(); else start();
    });

    start();
    return {
      step: step,
      next: next,
      start: start,
      stop: stop,
      secs: secs,
      urls: urls,
      auto: auto,
      index: () => idx,
    };
  }

  if (typeof window !== 'undefined') window.HDWall = { init: init };
})();
