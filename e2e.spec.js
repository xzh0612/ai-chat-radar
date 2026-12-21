const { test, expect } = require('@playwright/test');

const BASE = 'http://127.0.0.1:8765';

test('V1.0 E2E: load sample → scan → report renders', async ({ page }) => {
  const errors = [];
  const external = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => {
    const url = req.url();
    if (!url.startsWith(BASE) && !url.startsWith('data:') && url !== 'favicon.ico' && !url.startsWith('about:')) {
      external.push(url);
    }
  });

  await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);

  // Step 1: default Tab agent active
  await expect(page.locator('#tabAgent')).toHaveClass(/active/);
  await expect(page.locator('#panelAgent')).toBeVisible();

  // Step 2: switch to web paste
  await page.click('#tabWeb');
  await expect(page.locator('#panelWeb')).toBeVisible();
  await expect(page.locator('#panelAgent')).toBeHidden();

  // Step 3: load sample (web panel button is #loadSampleBtn2)
  await page.click('#loadSampleBtn2');
  await page.waitForTimeout(400);
  await expect(page.locator('#segmentList li')).toHaveCount(7);

  // Step 4: click scan
  await page.click('#scanBtn');
  // 至少 2.5s 动画 + 分析
  await page.waitForTimeout(3200);

  // 进入 reportView
  await expect(page.locator('#reportView')).toBeVisible({ timeout: 4000 });
  await expect(page.locator('#scanningView')).toBeHidden();

  // 主题切换
  await expect(page.locator('body')).toHaveClass(/theme-report/);

  // headline 非空
  const hlText = await page.locator('#reportHeadline').textContent();
  expect(hlText && hlText.trim().length > 10).toBeTruthy();

  // metrics 4 张
  await expect(page.locator('.metric-card')).toHaveCount(4);

  // SVG 双图
  expect(await page.locator('#topicsChart svg').count()).toBeGreaterThan(0);
  expect(await page.locator('#dailyChart svg').count()).toBeGreaterThan(0);

  // 计数
  const ach = await page.locator('#achCount').textContent();
  const una = await page.locator('#unaCount').textContent();
  const blind = await page.locator('#blindCount').textContent();
  expect(Number(ach)).toBeGreaterThanOrEqual(1);
  expect(Number(una)).toBeGreaterThanOrEqual(1);
  expect(Number(blind)).toBeGreaterThanOrEqual(1);

  // resume prompt 按钮存在（未完成 + 盲区里）
  const resumeBtns = await page.locator('.resume-btn').count();
  expect(resumeBtns).toBeGreaterThanOrEqual(2);

  // 合规声明
  await expect(page.locator('.disclaimer')).toBeVisible();

  // 控制台零报错
  expect(errors, 'console errors: ' + errors.join(' | ')).toHaveLength(0);

  // 零外部请求
  expect(external, 'external reqs: ' + external.join(' | ')).toHaveLength(0);
});
