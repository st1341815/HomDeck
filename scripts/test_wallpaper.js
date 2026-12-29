/* 壁纸轮播的状态机自测（不依赖浏览器，纯 node 跑）：
 *
 *   node scripts/test_wallpaper.js
 *
 * 覆盖：两层交叉淡入的层切换 / 旧层收敛 / 顺序循环 / 关掉开关 / 只有一张 / 间隔下限。
 * 前端只有一个真 DOM 才好验的部分是「过渡好不好看」，这里只保证状态不会错。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'app', 'static', 'js', 'wallpaper.js'),
  'utf8'
);

let failed = 0;
function check(name, cond, extra) {
  if (cond) {
    console.log('  ok   ' + name);
  } else {
    failed += 1;
    console.log('  FAIL ' + name + (extra === undefined ? '' : '  → ' + extra));
  }
}

function makeLayer(withOn) {
  const classes = new Set(withOn ? ['is-on'] : []);
  return {
    style: {},
    offsetWidth: 100,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    _classes: classes,
  };
}

function harness(opts) {
  const cfg = opts || {};
  const names = cfg.names || ['wall-a.webp', 'wall-b.webp', 'wall-c.webp'];
  const layers = [makeLayer(true), makeLayer(false)];
  const docs = {
    getElementById: (id) =>
      id === 'bg-data' ? { textContent: JSON.stringify(names) } : null,
    addEventListener: () => {},
    hidden: false,
  };
  const timers = { timeouts: [], intervals: [] };
  const ctx = { window: {}, console, JSON, Array, Math, parseInt, clearInterval, setInterval };
  vm.runInNewContext(SRC, ctx);

  const result = ctx.window.HDWall.init(
    {
      querySelectorAll: () => layers,
      dataset: {
        bgRotate: cfg.rotate === undefined ? '1' : cfg.rotate,
        bgInterval: cfg.interval === undefined ? '5' : cfg.interval,
      },
    },
    {
      doc: docs,
      setInterval: (fn) => { timers.intervals.push(fn); return timers.intervals.length; },
      clearInterval: () => {},
      setTimeout: (fn) => { timers.timeouts.push(fn); return timers.timeouts.length; },
    }
  );
  return { result, layers, timers };
}

function flushTimers(t) {
  const list = t.timeouts.splice(0);
  list.forEach((fn) => fn());
}

console.log('壁纸轮播');

// 1. 初始化：第一层在前、第二层垫底
{
  const { result, layers } = harness();
  check('初始化返回控制句柄', !!result);
  check('第一层在前（z-index -1）', layers[0].style.zIndex === '-1', layers[0].style.zIndex);
  check('第二层垫底（z-index -2）', layers[1].style.zIndex === '-2', layers[1].style.zIndex);
  check('第一层可见', layers[0]._classes.has('is-on'));
  check('第二层不可见', !layers[1]._classes.has('is-on'));
  check('间隔 5 秒', result.secs === 5, result.secs);
  check('URL 前缀正确', result.urls[0] === '/bg/wall-a.webp', result.urls[0]);
}

// 2. 切一张：第二层拿第二张图并抬到前面
{
  const { result, layers, timers } = harness();
  result.step();
  check('第二层换成第二张', layers[1].style.backgroundImage === 'url("/bg/wall-b.webp")',
    layers[1].style.backgroundImage);
  check('第二层在前', layers[1].style.zIndex === '-1');
  check('第一层退到后面', layers[0].style.zIndex === '-2');
  check('两层都可见（交叉淡入中）',
    layers[0]._classes.has('is-on') && layers[1]._classes.has('is-on'));
  flushTimers(timers);
  check('淡入结束后旧层收起', !layers[0]._classes.has('is-on'));
  check('新层保持可见', layers[1]._classes.has('is-on'));
}

// 3. 连续切换：顺序循环，且每次都是「空层」淡入
{
  const { result, layers, timers } = harness();
  result.step(); flushTimers(timers);
  result.step(); flushTimers(timers);
  check('第三张落在第一层', layers[0].style.backgroundImage === 'url("/bg/wall-c.webp")',
    layers[0].style.backgroundImage);
  check('第一层在前', layers[0].style.zIndex === '-1');
  result.step(); flushTimers(timers);
  check('循环回到第一张', layers[1].style.backgroundImage === 'url("/bg/wall-a.webp")',
    layers[1].style.backgroundImage);
}

// 4. 关掉轮播 / 只有一张 / 间隔过小
{
  const off = harness({ rotate: '0' });
  check('关掉轮播仍返回手动句柄', !!off.result);
  check('关掉轮播不自动计时', off.result && off.result.auto === false && off.timers.intervals.length === 0,
    off.timers.intervals.length);
  off.result.next();
  check('关掉轮播也能手动切下一张',
    off.layers[1].style.backgroundImage === 'url("/bg/wall-b.webp")',
    off.layers[1].style.backgroundImage);
  check('手动切换后下标前进', off.result.index() === 1, off.result.index());

  const one = harness({ names: ['wall-a.webp'] });
  check('只有一张不启动', one.result === null);
  const tiny = harness({ interval: '1' });
  check('间隔夹到 5 秒下限', tiny.result && tiny.result.secs === 5,
    tiny.result && tiny.result.secs);
}

// 5. 自动轮播开着时手动切：重新计时，避免刚点完就被定时器切走
{
  const { result, layers, timers } = harness();
  check('自动轮播启动一次计时', timers.intervals.length === 1, timers.intervals.length);
  result.next();
  check('手动切换后重新计时', timers.intervals.length === 2, timers.intervals.length);
  check('手动切换换了图', layers[1].style.backgroundImage === 'url("/bg/wall-b.webp")',
    layers[1].style.backgroundImage);
}

console.log(failed ? '\n失败 ' + failed + ' 项' : '\n全部通过');
process.exit(failed ? 1 : 0);
