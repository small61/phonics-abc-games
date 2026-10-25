const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const {pathToFileURL} = require('node:url');
const path = require('node:path');

(async () => {
  const browser = await chromium.launch({headless: true, ...(process.env.BROWSER_EXECUTABLE
    ? {executablePath: process.env.BROWSER_EXECUTABLE} : {channel: 'msedge'})});
  try {
    const page = await browser.newPage({viewport: {width: 390, height: 844}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.audioPlays = 0;
      window.audioPauses = 0;
      HTMLMediaElement.prototype.play = function () {
        window.heard = this.src.split('/').pop().replace('.mp3', '').toUpperCase();
        window.audioPlays++;
        return Promise.resolve();
      };
      HTMLMediaElement.prototype.pause = function () { window.audioPauses++; };
      // Synthetic lifecycle events test application logic, not OS suspension/BFCache.
      window.setHidden = hidden => {
        Object.defineProperty(document, 'hidden', {configurable: true, value: hidden});
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
    await page.goto(pathToFileURL(path.join(__dirname, '../alphabet-adventure.html')).href);
    await page.clock.install();
    const tick = () => page.clock.runFor(700);
    const hide = () => page.evaluate(() => window.setHidden(true));
    const restore = () => page.evaluate(() => window.setHidden(false));
    const lifecycle = type => page.evaluate(type => window.dispatchEvent(new PageTransitionEvent(type, {persisted: true})), type);
    const pick = text => page.locator('#choices').getByRole('button', {name: text, exact: true});
    const correct = async () => {
      const target = await page.evaluate(() => window.heard);
      const texts = await page.locator('#choices button').allTextContents();
      await pick(texts.find(text => text.toUpperCase() === target)).click();
    };
    const carrots = async n => assert.equal(await page.locator('#carrotCount').textContent(), '🥕 ' + n);
    const game = async () => {
      assert(await page.locator('#game').isVisible());
      assert(await page.locator('#setup').isHidden());
    };
    await page.evaluate(() => {
      document.querySelectorAll('#letters input').forEach((input, i) => input.checked = i < 4);
      document.querySelector('#letters input').dispatchEvent(new Event('change'));
    });
    await page.click('#start');

    // An unanswered question stays intact; backgrounding stops audio without replaying it.
    const initial = await page.locator('#choices').innerHTML();
    const pauses = await page.evaluate(() => window.audioPauses);
    await hide(); await tick(); await restore();
    await game();
    assert.equal(await page.locator('#choices').innerHTML(), initial);
    assert.equal(await page.evaluate(() => window.audioPlays), 1);
    assert((await page.evaluate(() => window.audioPauses)) > pauses);
    await page.click('#replay');
    assert.equal(await page.evaluate(() => window.audioPlays), 2);

    // Interrupt the earned-answer delay. Neither event order nor repeated restoration
    // may lose the reward, skip another round, or leave the answer cards locked.
    await correct(); await carrots(1);
    await hide(); await lifecycle('pagehide'); await tick();
    await game(); await carrots(1);
    assert.equal(await page.locator('#count').textContent(), '1 / 4 封信');
    await lifecycle('pageshow'); // Still hidden: do not advance or play audio.
    assert.equal(await page.evaluate(() => window.audioPlays), 2);
    await restore(); await lifecycle('pageshow'); await restore(); await tick();
    assert.equal(await page.locator('#count').textContent(), '2 / 4 封信');
    assert.equal(await page.locator('#choices button:enabled').count(), 4);
    await carrots(1);

    // pagehide/pageshow without visibilitychange must also preserve the transition.
    await correct(); await lifecycle('pagehide'); await tick();
    assert.equal(await page.locator('#count').textContent(), '2 / 4 封信');
    await lifecycle('pageshow'); await tick();
    assert.equal(await page.locator('#count').textContent(), '3 / 4 封信');
    await correct(); await tick(); await correct(); await hide(); await tick(); await restore();
    assert.equal(await page.locator('#game').getAttribute('data-mode'), 'pairs');
    await carrots(4); await page.click('#gift');
    const gift = await page.locator('#giftMessage').textContent();
    const letters = (await page.locator('#choices button').allTextContents()).filter(x => x === x.toUpperCase());
    await pick(letters[0]).click(); await pick(letters[0].toLowerCase()).click();
    await pick(letters[1].toLowerCase()).click();
    const board = await page.locator('#choices').innerHTML();
    const pairAudio = await page.evaluate(() => window.audioPlays);
    await hide(); await tick(); await restore();
    assert.equal(await page.locator('#choices').innerHTML(), board);
    assert.equal(await page.locator('#pairLines path').count(), 1);
    await carrots(5);
    await pick(letters[1]).click();
    for (const letter of letters.slice(2)) { await pick(letter).click(); await pick(letter.toLowerCase()).click(); }
    await hide(); await tick(); await restore();
    assert(await page.locator('#done').isVisible());
    await carrots(8);
    assert.equal(await page.locator('#finishStickers .earned').count(), 4);
    assert.equal(await page.locator('#giftMessage').textContent(), gift);
    assert.equal(await page.evaluate(() => window.audioPlays), pairAudio);
    const summary = await page.locator('#summary').textContent();
    await hide(); await lifecycle('pagehide'); await tick(); await restore(); await lifecycle('pageshow');
    assert(await page.locator('#done').isVisible());
    assert.equal(await page.locator('#summary').textContent(), summary);
    await page.click('#finishGift');
    assert(await page.locator('#finishGift').isDisabled());
    assert((await page.locator('#finishRewards').textContent()).includes('已打开 2 份礼物'));

    // Explicit restart/settings/stage changes still cancel old pending advancement.
    await page.click('#again'); await carrots(0);
    await correct(); await page.click('#retry'); await hide(); await restore(); await tick();
    await carrots(0); assert.equal(await page.locator('#count').textContent(), '1 / 4 封信');
    await correct(); await page.click('#change'); await hide(); await restore(); await tick();
    assert(await page.locator('#setup').isVisible());
    await page.click('#start'); await correct(); await page.locator('#stages button').nth(1).click();
    await hide(); await restore(); await tick(); await carrots(0);
    assert.equal(await page.locator('#game').getAttribute('data-mode'), 'pairs');
    assert.equal(await page.locator('#choices button:enabled').count(), 8);
    assert.deepEqual(errors, []);
    console.log('PASS: background/restore preserves questions, transitions, pairs, rewards, completion; explicit resets cancel stale transitions');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
