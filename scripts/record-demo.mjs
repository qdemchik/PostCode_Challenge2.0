import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright';

const recording = !process.argv.includes('--verify-only');
const channel = process.env.POSTCODE_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const temp = await mkdtemp(join(tmpdir(), 'postcode-demo-'));
const stateFile = join(temp, 'session.json');
const listener = createServer();
await new Promise((ready) => listener.listen(0, '127.0.0.1', ready));
const { port } = listener.address();
await new Promise((closed) => listener.close(closed));
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server/dist/index.js'], {
  env: { ...process.env, PORT: String(port), POSTCODE_SESSION_FILE: stateFile },
  stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
});

let browser;
try {
  const deadline = Date.now() + 10_000;
  while (!await fetch(`${base}/api/health`).then((response) => response.ok).catch(() => false)) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error('Сервер демо не запустился. Сначала соберите проект.');
    await pause(100);
  }
  browser = await chromium.launch({ channel });
  const size = { width: 1440, height: 900 };
  const context = await browser.newContext({
    viewport: size,
    reducedMotion: 'reduce',
    ...(recording ? { recordVideo: { dir: temp, size } } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => { window.print = () => {}; });
  const clicking = (name) => page.getByRole('button', { name, exact: true }).click();
  const open = (path) => page.goto(base + path, { waitUntil: 'domcontentloaded' });
  const note = async (title, message, seconds = 6) => {
    console.log(title);
    if (!recording) return;
    await page.evaluate(({ title, message }) => {
      document.getElementById('demo-caption')?.remove();
      const caption = document.createElement('aside');
      caption.id = 'demo-caption';
      caption.style.cssText = 'position:fixed;z-index:9999;bottom:20px;left:50%;transform:translateX(-50%);' +
        'width:min(820px,90vw);padding:14px 24px;border:1px solid #64748b;border-radius:10px;' +
        'background:#0f172a;color:#fff;font:18px/1.4 Segoe UI,sans-serif;text-align:center;pointer-events:none';
      const heading = document.createElement('strong');
      heading.textContent = title;
      const description = document.createElement('div');
      description.textContent = message;
      caption.append(heading, description);
      document.body.append(caption);
    }, { title, message });
    await pause(seconds * 1000);
  };
  const api = async (path) => {
    const response = await context.request.get(`${base}/api${path}`);
    assert.ok(response.ok(), path);
    return response.json();
  };
  const scan = async (barcode) => {
    const field = page.locator('#scan');
    await field.fill(barcode);
    await field.press('Enter');
  };
  const close = async (barcode) => {
    const shipment = await api(`/shipments/${barcode}`);
    assert.equal(shipment.status, 'placed');
    await open(`/containers?id=${shipment.containerId}`);
    await clicking('Закрыть ёмкость');
    await page.getByRole('link', { name: 'Открыть ярлык' }).waitFor();
    return shipment.containerId;
  };
  const demoPrint = async (path) => {
    await open(path);
    await clicking('Создать демо-задание');
    const watermark = page.locator('.paper-watermark');
    await watermark.waitFor();
    assert.equal(await watermark.textContent(), 'Не для печати');
  };

  await open('/');
  await page.getByRole('heading', { name: 'Исходящая почта сегодня' }).waitFor();
  await note('Исходящая почта · ОПС 114000', 'Демонстрация на синтетических отправлениях. От сканирования ШПИ до передачи водителю.');

  await open('/scan');
  await page.getByLabel('Подтверждать вложение сканированием ярлыка ёмкости').check();
  await scan('IN261116000001');
  await page.getByRole('heading', { name: 'Проверка отправления' }).waitFor().catch(async (error) => {
    const toast = await page.locator('.toast').allTextContents();
    throw new Error(`Сканирование не открыло карточку. ${toast.join(' ')} ${errors.join(' ')}`, { cause: error });
  });
  await clicking('Подобрать ёмкость');
  const expected = page.getByLabel(/Ярлык ожидаемой ёмкости/);
  const [containerId] = (await expected.locator('..').innerText()).match(/\d{16}/);
  await expected.fill('0000000000000000');
  await clicking('Подтвердить и вложить');
  await page.getByText(/Ярлык не совпал/).first().waitFor();
  await note('Проверка ярлыка', 'Чужой ярлык блокирует вложение. Правильный идентификатор можно считать сканером или ввести вручную.');
  await expected.fill(containerId);
  await clicking('Подтвердить и вложить');
  await page.getByRole('heading', { name: 'Проверка отправления' }).waitFor({ state: 'hidden' });
  await close('IN261116000001');

  await open('/scan');
  await scan('IN261116000219');
  const route = page.getByLabel('Направление для вложения');
  const distinctRoute = await route.locator('option').evaluateAll((options) =>
    options.find((option) => option.value && !option.value.endsWith('/108970'))?.value);
  assert.ok(distinctRoute, 'Для демонстрации нужно второе направление ф.23а.');
  await note('Приём и выбор маршрута', 'Новое принятое отправление доступно для сборки. Когда план даёт несколько вариантов, оператор видит подсказку и выбирает направление.');
  await route.selectOption(distinctRoute);
  await clicking('Сохранить направление');
  await page.getByText('(выбрал оператор)', { exact: false }).waitFor();
  await clicking('Подтвердить и вложить');
  await page.getByRole('heading', { name: 'Проверка отправления' }).waitFor({ state: 'hidden' });
  const secondContainer = await close('IN261116000219');
  await demoPrint(`/print/label/${containerId}`);
  await demoPrint(`/print/label/${secondContainer}`);

  await open('/demo');
  const sourceFailed = page.waitForResponse((res) => res.url().endsWith('/api/demo/toggle-error') && res.ok());
  await page.getByLabel('Источник данных недоступен').click();
  await sourceFailed;
  await open('/scan?series=1');
  await page.getByLabel('Демо-серия ШПИ (до 20)').fill('IN261116000003');
  await clicking('Отсканировать серию');
  await page.getByText(/Отсканировано: 1.*Без ответа: 1/).waitFor();
  await note('Скан без ответа остаётся в списке', 'Серия останавливается. Итог показывает, сколько ШПИ получено, вложено и осталось без ответа.');
  await open('/finish');
  await page.getByText(/Завершение заблокировано: 1 ШПИ/).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Сформировать ф.23а' }).isDisabled());
  await note('Завершение заблокировано', 'Документы нельзя сформировать, пока по одному из ШПИ нет ответа от источника.');
  await open('/demo');
  const sourceRestored = page.waitForResponse((res) => res.url().endsWith('/api/demo/toggle-error') && res.ok());
  await page.getByLabel('Источник данных недоступен').click();
  await sourceRestored;
  await open('/scan');
  await clicking('IN261116000003');
  await page.getByText(/Отсканировано: 1.*Без ответа: 0/).waitFor();
  await clicking('К сканированию');

  await open('/finish');
  await page.getByText(/Будет сформировано накладных: 2/).waitFor();
  await clicking('Сформировать ф.23а');
  await page.getByRole('link', { name: 'Открыть накладную' }).nth(1).waitFor();
  const { items } = await api('/waybills');
  assert.equal(items.length, 2);
  assert.equal(new Set(items.map((item) => item.directionId)).size, 2);
  await note('Ф.23а по направлениям', 'Система оформляет две накладные. Каждая содержит ёмкости одного направления ф.23а.');

  const waybill = items.find((item) => item.containerIds.includes(containerId));
  await demoPrint(`/print/waybill/${waybill.id}`);
  await clicking('Копия / PDF');
  assert.equal(await page.getByRole('button', { name: 'Подтвердить бумажный экземпляр' }).count(), 0);
  await note('Повторная печать', 'На копии документа виден водяной знак «Не для печати». Статус оригинала сохраняется.');

  await open('/finish');
  await page.locator(`[id="waybill-${waybill.id}"]`).getByRole('button', { name: 'Подтвердить готовность' }).click();
  await page.locator(`[id="waybill-${waybill.id}"]`).getByRole('link', { name: 'Сверить и передать' }).click();
  await page.locator('#handover-code').fill(containerId);
  await clicking('Сверить');
  await clicking('Подтвердить передачу водителю');
  await page.getByText(/Передано водителю/).waitFor();
  await note('Передача подтверждена', 'После сверки ярлыка в истории остаются состав накладной и время передачи водителю.');
  assert.deepEqual(errors, []);
  const video = page.video();
  await context.close();
  if (video) {
    const output = resolve('artifacts/postcode-demo.webm');
    await mkdir(resolve('artifacts'), { recursive: true });
    await video.saveAs(output);
    console.log(output);
    await video.delete();
  }
} finally {
  await browser?.close();
  const exited = new Promise((done) => {
    if (server.exitCode !== null || server.signalCode !== null) done();
    else server.once('exit', done);
  });
  server.kill();
  await exited;
  await rm(stateFile, { force: true });
}
