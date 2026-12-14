const { test, expect } = require('@playwright/test');
const { launch } = require('./helpers');

test('minecraft tools: add a server, tabs switch, no CSP violations', async () => {
  const { app, page, cspViolations } = await launch();
  await page.click('#rail-minecraft');
  await expect(page.locator('#mc-chip')).toHaveText('Not connected');
  await page.click('#mc-new');
  const form = page.locator('#mc-form');
  const texts = form.locator('input[type=text]');
  await texts.nth(0).fill('Test server');
  await texts.nth(1).fill('127.0.0.1');
  await texts.nth(2).fill('mc');
  await form.getByRole('button', { name: 'Save', exact: true }).click(); // no password: works without an OS keyring
  await expect(page.locator('#mc-server option')).toHaveCount(1);
  await page.click('.mc-tab[data-tab="console"]');
  await expect(page.locator('#mc-pane-console')).toBeVisible();
  await page.click('.mc-tab[data-tab="props"]');
  await expect(page.locator('#mc-pane-props')).toBeVisible();
  const st = await page.evaluate(() => window.nexo.mcStatus(document.querySelector('#mc-server').value));
  expect(st.ok).toBe(false); // nothing listens there: an error, not a crash
  const bad = await page.evaluate(() => window.nexo.mcMrInstall('../x', undefined));
  expect(bad.ok).toBe(false);
  expect(cspViolations).toEqual([]);
  await app.close();
});
