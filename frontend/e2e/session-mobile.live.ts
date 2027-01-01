import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { liveStack, stop } from './liveStack';

test.use({ isMobile: true, hasTouch: true });

test('Sessions keeps phone conversations readable and the desktop outline preference independent', async ({ page }, info) => {
  const cwd = info.outputPath('stack');
  const dir = resolve(cwd, '.dsh/sessions/project/conversation');
  await mkdir(dir, { recursive: true });
  const title = '重连后恢复当前会话';
  const imageTitle = 'Wide screenshot and long command';
  const screenshot = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2000;
    canvas.height = 600;
    return canvas.toDataURL().split(',')[1];
  });
  const claude = resolve(cwd, '.claude/projects/sample');
  await mkdir(claude, { recursive: true });
  const sessionId = '11111111-2222-4333-8444-555555555555';
  const messages = [
    { role: 'user', content: [
      { type: 'text', text: imageTitle },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: screenshot } },
    ] },
    { role: 'assistant', content: [
      { type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'echo ' + 'x'.repeat(600) } },
    ] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'ok' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Finished' }] },
  ];
  await writeFile(resolve(claude, sessionId + '.jsonl'), messages.map((message, i) => JSON.stringify({
    sessionId, type: message.role, uuid: 'message-' + i, cwd: '/workspace/sample',
    timestamp: new Date(1700000000000 + i * 1000).toISOString(), message,
  })).join('\n') + '\n');
  const lines = [JSON.stringify({ type: 'session', id: 'mobile', cwd: '/workspace/sample' })];
  for (let i = 0; i < 50; i++) {
    const time = 1700000000000 + i * 2000;
    const prompt = { type: 'text', text: i ? 'Question ' + i : title };
    const reply = { type: 'text', text: i ? 'Reply ' + i : '预览文件与端口转发\n\n```ts\n' + 'x'.repeat(250) + '\n```' };
    if (i === 48) reply.text += '\n\n' + 'Variable height paragraph.\n\n'.repeat(80);
    lines.push(JSON.stringify({ type: 'user/message', time, data: { content: [prompt] } }));
    lines.push(JSON.stringify({ type: 'assistant/message', time: time + 1000, data: { message: { content: [reply] } } }));
  }
  await writeFile(resolve(dir, 'session.v1.jsonl'), lines.join('\n') + '\n');
  const { origin, hub, startAgent } = await liveStack(cwd);
  const agent = startAgent();
  const failures: string[] = [];
  page.on('pageerror', e => failures.push(e.message));
  try {
    await expect.poll(async () => (await page.request.get(origin + '/api/health').catch(() => null))?.status()).toBe(200);
    await page.goto(origin);
    await page.locator('#fb-username').fill('admin');
    await page.locator('#fb-password').fill('dev-password');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByTitle(/^isolated-test \(Online/).click({ timeout: 15000 });
    await page.getByTitle('Sessions', { exact: true }).click();
    const sessions = page.locator('[data-session-manager-host]');
    const button = (name: string) => sessions.getByRole('button', { name, exact: true });
    const phone = (width: number) => page.setViewportSize({ width, height: 924 });
    await phone(412);
    await sessions.getByText('All apps', { exact: true }).tap();
    const marks = page.getByRole('menu').locator('[data-app-glyph]');
    await expect(marks).toHaveCount(19);
    const paths = await marks.evaluateAll(icons => icons.map(icon =>
      Array.from(icon.querySelectorAll('path'), p => p.getAttribute('d')).join('')));
    expect(paths.every(Boolean)).toBe(true);
    expect(new Set(paths).size).toBe(paths.length);
    await page.keyboard.press('Escape');
    await sessions.getByPlaceholder(/Search titles/).fill(title);
    await expect(button(title)).toBeVisible();
    await expect(sessions.getByRole('checkbox')).toHaveCount(0);
    const menu = page.getByRole('menu');
    const checkMenu = async (trigger: string, action: string) => {
      await button(trigger).tap();
      await expect(menu.getByText(action, { exact: true })).toBeVisible();
      await expect(menu).not.toContainText(/delete|select multiple/i);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    };
    await checkMenu('More session actions', 'Refresh list');
    await checkMenu('More actions for ' + title, 'Copy source file path');
    await button(title).tap();

    const region = sessions.getByRole('region', { name: 'Conversation content' });
    const outline = button('Conversation outline');
    const dialog = page.getByRole('dialog', { name: 'Conversation outline' });
    const nav = sessions.getByRole('navigation', { name: 'Conversation' });
    const firstPrompt = region.locator('[data-row-kind="question"]').first();
    await expect(region.getByText('预览文件与端口转发')).toBeVisible();
    await checkMenu('More actions for ' + title, 'Copy as Markdown');
    await button('Display options').tap();
    const option = menu.getByRole('menuitemcheckbox', { name: 'Expand all steps' });
    const labelInset = () => option.evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el.firstChild!);
      return text.getBoundingClientRect().left - el.getBoundingClientRect().left;
    });
    const inset = await labelInset();
    expect(inset).toBeLessThanOrEqual(12);
    const checked = await option.getAttribute('aria-checked');
    await option.tap();
    await expect(option).toHaveAttribute('aria-checked', checked === 'true' ? 'false' : 'true');
    expect(await labelInset()).toBe(inset);
    await page.keyboard.press('Escape');
    await expect(region).toBeVisible();
    for (const width of [412, 320]) {
      await phone(width);
      await expect(nav).toHaveCount(0);
      // A non-overlay scrollbar takes space inside the reader on WebKit.
      await expect.poll(() => region.evaluate(el => [el.getBoundingClientRect().width, el.scrollWidth - el.clientWidth])).toEqual([width, 0]);
      await expect.poll(() => firstPrompt.evaluate(el => el.clientHeight)).toBeLessThan(115);
    }
    await button('Find in session').tap();
    await sessions.getByRole('textbox', { name: 'Find text' }).fill('预览文件');
    await expect(button('Close find')).toBeInViewport({ ratio: 1 });
    await button('Close find').tap();
    await button('Jump to latest message').tap();
    await expect(region.getByText('Reply 49', { exact: true })).toBeInViewport();
    await expect.poll(() => region.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThan(2);
    await region.evaluate(el => { el.scrollTop = 0; });
    await expect(region.getByText(title, { exact: true })).toBeInViewport();
    await outline.tap();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await outline.tap();
    await dialog.getByText('Question 49', { exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(region.getByText('Question 49', { exact: true })).toBeInViewport();

    const desktop = () => page.setViewportSize({ width: 1280, height: 800 });
    await desktop();
    await expect(nav).toBeVisible();
    await outline.tap();
    await expect(nav).toHaveCount(0);
    await phone(412);
    await outline.tap();
    await expect(dialog).toBeVisible();
    await desktop();
    await expect(nav).toHaveCount(0);
    await phone(412);
    await expect(nav).toHaveCount(0);
    await button('Back to sessions').tap();
    await sessions.getByPlaceholder(/Search titles/).fill(imageTitle);
    await button(imageTitle).tap();
    const image = region.locator('img').first();
    await expect.poll(() => image.evaluate(el => el instanceof HTMLImageElement && el.naturalWidth)).toBe(2000);
    const tool = region.locator('[data-row-kind="step"] button[aria-expanded]').first();
    await expect(tool).toBeVisible();
    for (const width of [412, 320]) {
      await phone(width);
      await expect.poll(() => region.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
      expect(await image.evaluate(el => el.clientWidth)).toBeLessThanOrEqual(240);
      expect(await tool.evaluate(el => el.getBoundingClientRect().height)).toBe(32);
    }
    expect(failures).toEqual([]);
  } finally {
    await Promise.all([stop(agent), stop(hub)]);
  }
});
