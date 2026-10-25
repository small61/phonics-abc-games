// Dependency-free lifecycle regression tests: real game script, small DOM/audio/timer doubles.
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function game() {
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {};
      this.hidden = false; this.disabled = false; this.textContent = ''; this.className = '';
      this.style = {setProperty() {}};
      this.classList = {
        contains: name => this.className.split(' ').includes(name),
        add: (...names) => { this.className = [...new Set([...this.className.split(' ').filter(Boolean), ...names])].join(' '); },
        remove: (...names) => { this.className = this.className.split(' ').filter(x => !names.includes(x)).join(' '); },
        toggle: (name, on) => { if (on ?? !this.classList.contains(name)) this.classList.add(name); else this.classList.remove(name); }
      };
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    querySelectorAll(selector) {
      const descendants = this.children.filter(x => x instanceof Element).flatMap(x => [x, ...x.querySelectorAll('*')]);
      return descendants.filter(x => selector === '*' || (selector === 'input:checked' ? x.tagName === 'input' && x.checked : x.tagName === selector));
    }
    setAttribute(key, value) { this.attributes[key] = value; }
    getBoundingClientRect() { return {left: 0, top: 0, width: 100, height: 100}; }
    cloneNode() { const clone = new Element(this.tagName); clone.textContent = this.textContent; clone.className = this.className; return clone; }
    click() { if (!this.disabled) this.onclick?.(); }
  }
  const html = fs.readFileSync(path.join(__dirname, '../alphabet-adventure.html'), 'utf8');
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  elements.game.hidden = elements.done.hidden = true;
  elements.stages.append(...[0, 1].map(mode => { const button = new Element('button'); button.dataset.mode = String(mode); return button; }));
  const docEvents = {}, winEvents = {}, timers = new Map();
  let now = 0, sequence = 0, heard, plays = 0, pauses = 0;
  const document = {
    hidden: false, getElementById: id => elements[id],
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    addEventListener: (event, fn) => { docEvents[event] = fn; }
  };
  const window = {addEventListener: (event, fn) => { winEvents[event] = fn; }};
  class Audio {
    play() { heard = path.basename(this.src, '.mp3').toUpperCase(); plays++; return Promise.resolve(); }
    pause() { pauses++; }
  }
  vm.runInNewContext(fs.readFileSync(process.env.GAME_SCRIPT || path.join(__dirname, '../alphabet-adventure.js'), 'utf8'), {
    document, window, Audio,
    setTimeout: (fn, delay) => { const id = ++sequence; timers.set(id, {fn, at: now + delay}); return id; },
    clearTimeout: id => timers.delete(id)
  });
  const tick = (ms = 700) => {
    const end = now + ms;
    while (true) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].fn();
    }
    now = end;
  };
  const pick = text => { const button = elements.choices.children.find(x => x.textContent === text); assert(button, text); button.click(); };
  const hide = () => { document.hidden = true; docEvents.visibilitychange(); };
  const restore = () => { document.hidden = false; docEvents.visibilitychange(); };
  const start = (count = 4) => {
    elements.letters.querySelectorAll('input').forEach((input, i) => input.checked = i < count);
    elements.letters.querySelectorAll('input')[0].onchange(); elements.start.click();
  };
  return {elements, document, tick, pick, hide, restore, start,
    event: type => winEvents[type](),
    correct: () => pick(elements.choices.children.find(x => x.textContent.toUpperCase() === heard).textContent),
    carrots: n => assert.equal(elements.carrotCount.textContent, '🥕 ' + n),
    get plays() { return plays; }, get pauses() { return pauses; }};
}

test('unanswered question and audio survive hide/restore without autoplay', () => {
  const g = game(); g.start(); const cards = g.elements.choices.children; const pauses = g.pauses;
  g.hide(); g.tick(); g.restore();
  assert.equal(g.elements.game.hidden, false); assert.equal(g.elements.choices.children, cards);
  assert.equal(g.plays, 1); assert(g.pauses > pauses); g.elements.replay.click(); assert.equal(g.plays, 2);
});

test('earned answer resumes once across repeated visibility and page lifecycle events', () => {
  const g = game(); g.start(); g.correct(); g.carrots(1);
  g.hide(); g.event('pagehide'); g.tick();
  assert.equal(g.elements.game.hidden, false); assert.equal(g.elements.count.textContent, '1 / 4 封信');
  g.event('pageshow'); assert.equal(g.plays, 1); // pageshow while still hidden
  g.restore(); g.event('pageshow'); g.restore(); g.tick();
  assert.equal(g.elements.count.textContent, '2 / 4 封信'); g.carrots(1);
  assert(g.elements.choices.children.every(x => !x.disabled));
  g.correct(); g.event('pagehide'); g.tick();
  assert.equal(g.elements.count.textContent, '2 / 4 封信');
  g.event('pageshow'); g.tick(); assert.equal(g.elements.count.textContent, '3 / 4 封信'); g.carrots(2);
});

test('a delayed timer firing while hidden waits for foreground restoration', () => {
  const g = game(); g.start(); g.correct(); g.document.hidden = true; g.tick();
  assert.equal(g.elements.count.textContent, '1 / 4 封信'); g.restore(); g.tick();
  assert.equal(g.elements.count.textContent, '2 / 4 封信'); g.carrots(1);
});

test('pair selection, matches, rewards, final transition and completion survive backgrounding', () => {
  const g = game(); g.start();
  for (let i = 0; i < 4; i++) { g.correct(); g.tick(); }
  g.carrots(4); g.elements.gift.click(); const gift = g.elements.giftMessage.textContent;
  const letters = g.elements.choices.children.map(x => x.textContent).filter(x => x === x.toUpperCase());
  g.pick(letters[0]); g.pick(letters[0].toLowerCase()); g.pick(letters[1].toLowerCase());
  const cards = g.elements.choices.children; const plays = g.plays;
  g.hide(); g.tick(); g.restore();
  assert.equal(g.elements.choices.children, cards); assert.equal(g.elements.pairLines.children.length, 1);
  assert.equal(cards.filter(x => x.classList.contains('selected')).length, 1); g.carrots(5);
  g.pick(letters[1]);
  for (const letter of letters.slice(2)) { g.pick(letter); g.pick(letter.toLowerCase()); }
  g.hide(); g.tick(); assert.equal(g.elements.game.hidden, false); g.restore();
  assert.equal(g.elements.done.hidden, false); g.carrots(8);
  assert.equal(g.elements.finishStickers.children.length, 4); assert.equal(g.elements.giftMessage.textContent, gift);
  const summary = g.elements.summary.textContent;
  g.hide(); g.event('pagehide'); g.tick(); g.restore(); g.event('pageshow');
  assert.equal(g.elements.done.hidden, false); assert.equal(g.elements.summary.textContent, summary);
  assert.equal(g.plays, plays); g.elements.finishGift.click();
  assert.equal(g.elements.finishGift.disabled, true); assert.match(g.elements.finishRewards.textContent, /已打开 2 份礼物/);
  g.elements.again.click(); g.carrots(0); assert.equal(g.elements.game.hidden, false);
});

test('explicit retry, settings and stage changes cancel stale transitions', () => {
  const g = game(); g.start(); g.correct(); g.elements.retry.click(); g.hide(); g.restore(); g.tick();
  g.carrots(0); assert.equal(g.elements.count.textContent, '1 / 4 封信');
  g.correct(); g.elements.change.click(); g.hide(); g.restore(); g.tick(); assert.equal(g.elements.setup.hidden, false);
  g.elements.start.click(); g.correct(); g.elements.stages.children[1].click(); g.hide(); g.restore(); g.tick();
  g.carrots(0); assert.equal(g.elements.game.dataset.mode, 'pairs');
  assert.equal(g.elements.choices.children.filter(x => !x.disabled).length, 8);
});


test('already completed screen remains visible with unclaimed gifts', () => {
  const g = game(); g.start();
  for (let i = 0; i < 4; i++) { g.correct(); g.tick(); }
  const letters = g.elements.choices.children.map(x => x.textContent).filter(x => x === x.toUpperCase());
  for (const letter of letters) { g.pick(letter); g.pick(letter.toLowerCase()); }
  g.tick(); assert.equal(g.elements.done.hidden, false);
  const summary = g.elements.summary.textContent;
  g.hide(); g.tick(); g.restore();
  assert.equal(g.elements.done.hidden, false); assert.equal(g.elements.summary.textContent, summary);
  g.carrots(8); assert.equal(g.elements.finishGift.disabled, false);
});

test('non-final pair round resumes into the next pair board exactly once', () => {
  const g = game(); g.start(12); g.elements.stages.children[1].click();
  const letters = g.elements.choices.children.map(x => x.textContent).filter(x => x === x.toUpperCase());
  for (const letter of letters) { g.pick(letter); g.pick(letter.toLowerCase()); }
  g.hide(); g.tick(); g.restore(); g.restore(); g.tick();
  g.carrots(6); assert.equal(g.elements.count.textContent, '2 / 2 封信');
  assert.equal(g.elements.choices.children.filter(x => !x.disabled).length, 12);
  assert.equal(g.elements.pairLines.children.length, 0);
});
