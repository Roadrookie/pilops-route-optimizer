// Floating window (page mode) test: resize by dragging the corner, size remembered, double-click resets. Mock pilops.com page.
const { chromium } = require('playwright'); const path = require('path'), os = require('os'), fs = require('fs');
const ext = path.join(__dirname, '..', 'ext'); let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'profl-')), { executablePath: '/usr/bin/google-chrome', headless: false, args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  await ctx.route('https://pilops.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<html><body><div id="x">mock</div></body></html>' }));
  await ctx.route('https://apiv2.pilops.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{}' }));
  await ctx.route(/arcgisonline|openstreetmap|githubusercontent/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  const page = await ctx.newPage(); await page.setViewportSize({ width: 1400, height: 900 });
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto('https://pilops.com/en/app'); await page.waitForSelector('#plo-toggle', { timeout: 8000 });
  await page.click('#plo-toggle'); await page.waitForSelector('#plo-panel', { state: 'visible' });
  const size = () => page.evaluate(() => { const r = document.getElementById('plo-panel').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; });
  await page.evaluate(() => { const p = document.getElementById('plo-panel'); p.style.left = '600px'; p.style.top = '20px'; });
  const s0 = await size(); ok(Math.abs(s0.w - 400) <= 2, 'default width about 400 (' + s0.w + 'x' + s0.h + ')');
  const drag = async (sel, dx, dy) => { const b = await page.locator(sel).boundingBox(); await page.mouse.move(b.x + 10, b.y + 10); await page.mouse.down(); await page.mouse.move(b.x + 10 + dx, b.y + 10 + dy, { steps: 6 }); await page.mouse.up(); };
  await drag('#plo-resize', 150, 60);
  const s1 = await size(); ok(s1.w >= 548 && s1.w <= 552 && s1.h >= s0.h + 55, 'right corner: grows right and down: ' + s1.w + 'x' + s1.h);
  const left0 = await page.evaluate(() => document.getElementById('plo-panel').getBoundingClientRect().left);
  await drag('#plo-resize-l', -100, 0);
  const s1b = await size(); const left1 = await page.evaluate(() => document.getElementById('plo-panel').getBoundingClientRect().left);
  ok(s1b.w >= 648 && s1b.w <= 652 && Math.abs(left1 - (left0 - 100)) <= 2, 'left corner: grows to the left, right edge stays: ' + s1b.w + ' wide, left ' + Math.round(left0) + ' -> ' + Math.round(left1));
  await drag('#plo-resize', -900, -900);
  const s2 = await size(); ok(s2.w === 320 && s2.h === 360, 'cannot get smaller than 320x360: ' + s2.w + 'x' + s2.h);
  { const g = await page.evaluate(() => { const t = document.querySelector('#plo-panel-header .plo-beta-tag').getBoundingClientRect(), h = document.getElementById('plo-panel-header').getBoundingClientRect(), p = document.getElementById('plo-panel').getBoundingClientRect(); return { inside: t.right <= p.right && t.left >= p.left, oneLine: t.height < 24, below: t.top >= h.top }; });
    ok(g.inside && g.oneLine, 'smallest size: the beta badge is whole and not cut off: ' + JSON.stringify(g)); }
  await drag('#plo-resize', 250, 150);
  const s3 = await size(); await page.reload(); await page.waitForSelector('#plo-toggle'); await page.click('#plo-toggle'); await page.waitForSelector('#plo-panel', { state: 'visible' });
  const s4 = await size(); ok(Math.abs(s4.w - s3.w) <= 1 && Math.abs(s4.h - s3.h) <= 1, 'size is remembered after reload: ' + s3.w + 'x' + s3.h + ' -> ' + s4.w + 'x' + s4.h);
  ok(await page.evaluate(() => { const p = document.getElementById('plo-panel').getBoundingClientRect(), b = document.getElementById('plo-bar'); const r = b.getBoundingClientRect(); return r.bottom <= p.bottom + 1 && r.top >= p.top; }), 'bottom bar stays inside the resized window');
  await page.dblclick('#plo-resize'); await page.waitForTimeout(200);
  const s5 = await size(); ok(Math.abs(s5.w - 400) <= 2, 'double-click resets to 400 wide: ' + s5.w + 'x' + s5.h);
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs[0] : ''));
  console.log(pass + ' passed, ' + fail + ' failed'); await ctx.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e.message.slice(0, 400)); process.exit(1); });
