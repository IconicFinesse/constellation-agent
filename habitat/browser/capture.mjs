// CA 2.0 screenshot capture — runs inside the disposable browser
// container the runner spawns per capture (0.84.0). Plants the
// short-lived capture token the way a real sign-in does — BOTH the
// ca2 cookie (which the browser's module imports ride on; they
// cannot send headers) and localStorage (which the API layer reads)
// — loads the habitat's own window, waits for the shell to compose,
// and writes a viewport PNG plus a meta file saying whether the app
// actually composed — a capture of the sign-in screen must never
// masquerade as a capture of the app.
//
// NOTE: this file is embedded verbatim in runner/runner.mjs for the
// image self-heal, so it avoids template literals on purpose (plain
// string concatenation only) — keep it that way.
import puppeteer from 'puppeteer-core';
import * as fs from 'fs';

const url = process.env.SHOT_URL || '';
const token = process.env.SHOT_TOKEN || '';
const width = Number(process.env.SHOT_W || 1440);
const height = Number(process.env.SHOT_H || 900);
const OUT = '/work/shot.png';
const META = '/work/meta.json';

function writeMeta(obj) {
  try { fs.writeFileSync(META, JSON.stringify(obj)); } catch { /* the PNG is the product; meta is a courtesy */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!url || !token) { console.error('SHOT_URL and SHOT_TOKEN are required'); process.exit(2); }
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: width, height: height });
    const origin = new URL(url).origin;
    await page.setCookie({ name: 'ca2', value: token, url: origin, httpOnly: true, sameSite: 'Lax' });
    await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('ca2-token', t); } catch { /* storage unavailable: the capture will show sign-in and say so */ } }, token);
    let navError = '';
    try {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
    } catch (e) { navError = String(e && e.message ? e.message : e); }
    let composed = false;
    try {
      await page.waitForSelector('.menu-bar', { timeout: 15000 });
      composed = true;
    } catch { composed = false; }
    // Surfaces mount lazily after the shell: give in-flight module
    // compiles and fetches a chance to finish before the shot, or a
    // cold backend's first surface can be caught mid-load (a real
    // 0.84.0 probe capture showed exactly that toast).
    try { await page.waitForNetworkIdle({ idleTime: 800, timeout: 10000 }); } catch { /* a busy page is still a page */ }
    await sleep(1500);
    const title = await page.title().catch(() => '');
    await page.screenshot({ path: OUT, fullPage: false });
    writeMeta({ composed: composed, title: title, navError: navError });
    console.log('captured ' + url + ' composed=' + composed);
  } finally {
    await browser.close().catch(() => {});
  }
})().catch((e) => { console.error('capture failed: ' + String(e && e.message ? e.message : e)); process.exit(3); });
