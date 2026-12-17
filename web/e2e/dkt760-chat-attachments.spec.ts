import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, expectAxeClean, test, useSeededContainer } from './fixtures';

useSeededContainer();

const out = process.env.DOCKET_E2E_SCREENSHOTS;
const at = '2026-12-15T17:00:00Z';

test('chat files in the epic and Advisor match the reviewed states in both themes', async ({
  agent,
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await agent.call('create_item', {
    project: 'RCP',
    type: 'Epic',
    title: 'Attachment review',
    status: 'inbox',
  });
  expect(created.isError, created.text).toBe(false);
  const id = (created.structured.item as { id: string }).id;
  await page.goto(`/items/${id}?tab=planning`);
  await page
    .getByRole('region', { name: 'Planning' })
    .getByRole('button', { name: 'Start planning' })
    .click();

  const png = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#dcecf6';
      context.fillRect(0, 0, 640, 360);
      context.fillStyle = '#1b4867';
      context.font = 'bold 32px sans-serif';
      context.fillText('Chat file review', 42, 68);
      context.fillStyle = '#408bb5';
      context.fillRect(54, 130, 148, 100);
      context.fillStyle = '#71b38c';
      context.fillRect(438, 130, 148, 100);
      context.strokeStyle = '#1b4867';
      context.lineWidth = 7;
      context.beginPath();
      context.moveTo(202, 180);
      context.lineTo(438, 180);
      context.stroke();
      context.fillStyle = '#17354a';
      context.font = '21px sans-serif';
      context.fillText('Owner', 93, 190);
      context.fillText('Agent', 482, 190);
      return canvas.toDataURL('image/png').split(',')[1]!;
    }),
    'base64',
  );
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n');
  const picture = {
    id: 'ca_picture',
    name: 'architecture.png',
    mime: 'image/png',
    size: png.length,
    kind: 'image',
  };
  const pdfFile = {
    id: 'ca_pdf',
    name: 'review.pdf',
    mime: 'application/pdf',
    size: pdf.length,
    kind: 'pdf',
  };
  const epic = {
    id: `ch_e_${id}`,
    project_key: 'RCP',
    scope: 'epic',
    item_id: id,
    role: 'planner',
    agent: null,
    model: null,
    agent_session_id: null,
    session_agent: null,
    status: 'idle',
    totals_json: '{}',
    version: 2,
    created_at: at,
    updated_at: at,
  };
  const advisor = { ...epic, id: 'ch_a_RCP', scope: 'advisor', item_id: null, role: 'advisor' };
  let sent = false;
  const read = (chat: typeof epic | typeof advisor) => ({
    chat,
    next_before: null,
    cards_next_after: null,
    cards: [],
    messages: sent
      ? [
          {
            id: 'cm_reply',
            chat_id: chat.id,
            author: 'agent',
            kind: 'text',
            body: 'I read the picture and the review notes.',
            turn_id: 'ct_1',
            ref_json: null,
            created_at: at,
            turn_state: 'done',
            turn_agent: 'fake-agent',
          },
          {
            id: 'cm_owner',
            chat_id: chat.id,
            author: 'owner',
            kind: 'text',
            body: 'Please review these files.',
            turn_id: 'ct_1',
            ref_json: null,
            created_at: at,
            turn_state: 'done',
            attachments: [picture, pdfFile],
          },
        ]
      : [],
  });
  await page.route(`**/api/items/${id}/chat`, (route) => route.fulfill({ json: read(epic) }));
  await page.route('**/api/projects/RCP/chats/advisor', (route) =>
    route.fulfill({ json: read(advisor) }),
  );
  await page.route(/\/api\/chats\/ch_[ae]_[^/]+\/status$/, (route) => {
    const chat = route.request().url().includes('ch_a_RCP') ? advisor : epic;
    return route.fulfill({
      json: {
        chat,
        unread_count: 0,
        latest_agent_message_id: null,
        default_agent: 'fake-agent',
        runner: {
          version: 'test',
          last_seen_at: new Date().toISOString(),
          agents: [{ name: 'fake-agent', state: 'ready' }],
        },
      },
    });
  });
  await page.route(/\/api\/chats\/ch_[ae]_[^/]+\/attachments\/ca_picture\/content$/, (route) =>
    route.fulfill({ body: png, contentType: 'image/png' }),
  );
  await page.route(/\/api\/chats\/ch_[ae]_[^/]+\/attachments\/ca_pdf\/content$/, (route) =>
    route.fulfill({ body: pdf, contentType: 'application/pdf' }),
  );
  const capture = async (name: string) => {
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((value) => {
        document.body.dataset.theme = value;
      }, theme);
      await expectAxeClean(page, `${name} ${theme}`, { themes: [theme] });
      await page.evaluate((value) => {
        document.body.dataset.theme = value;
      }, theme);
      if (out) {
        mkdirSync(out, { recursive: true });
        await page.screenshot({ path: join(out, `dkt760-${name}-${theme}.png`) });
      }
    }
  };
  const choose = async (scope: ReturnType<typeof page.locator>) => {
    const picker = page.waitForEvent('filechooser');
    await expect(scope.getByRole('button', { name: 'Attach' }).locator('svg')).toBeVisible();
    await scope.getByRole('button', { name: 'Attach' }).click();
    await (
      await picker
    ).setFiles([
      { name: 'architecture.png', mimeType: 'image/png', buffer: png },
      { name: 'review.pdf', mimeType: 'application/pdf', buffer: pdf },
    ]);
    await expect(scope.getByText('architecture.png')).toBeVisible();
    await expect(scope.getByText('review.pdf')).toBeVisible();
    await expect(
      scope.getByText(
        'These files go to fake-agent and, if a usage limit switches agents, to the next agent.',
      ),
    ).toBeVisible();
  };

  await page.goto(`/items/${id}?tab=chat`);
  await choose(page.getByRole('region', { name: 'Epic chat' }));
  await capture('epic-addfiles');
  await page.reload();
  await page.getByRole('button', { name: 'Advisor' }).click();
  const panel = page.getByRole('complementary', { name: /Advisor · RCP/ });
  await choose(panel);
  await capture('advisor-addfiles');

  sent = true;
  await page.reload();
  await expect(page.getByRole('button', { name: 'View architecture.png' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'review.pdf' })).toBeVisible();
  expect(
    await page
      .locator('.chat-message-user .chat-sent-files')
      .evaluate((files) => files.nextElementSibling?.classList.contains('chat-owner-text')),
  ).toBe(true);
  await capture('sentfiles');

  sent = false;
  await page.reload();
  const picker = page.waitForEvent('filechooser');
  await page
    .getByRole('region', { name: 'Epic chat' })
    .getByRole('button', { name: 'Attach' })
    .click();
  await (
    await picker
  ).setFiles([
    { name: 'architecture.png', mimeType: 'image/png', buffer: png },
    { name: 'release-journey.webm', mimeType: 'video/webm', buffer: Buffer.from('video') },
    {
      name: 'dkt-307-evidence.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.alloc(38 * 1024 * 1024),
    },
    { name: '.env', mimeType: 'text/plain', buffer: Buffer.from('KEY=value') },
  ]);
  await expect(page.getByText('architecture.png')).toBeVisible();
  await expect(
    page.getByText(
      'This file goes to fake-agent and, if a usage limit switches agents, to the next agent.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toContainText(
    'release-journey.webm was not added. Attach pictures, PDFs or text files.',
  );
  await expect(page.getByRole('alert')).toContainText(
    'dkt-307-evidence.pdf was not added. It is 38 MB and the limit is 10 MB.',
  );
  await expect(page.getByRole('alert')).toContainText(
    '.env was not added because it can hold passwords or keys.',
  );
  await capture('badfiles');

  sent = true;
  await page.reload();
  await page.getByRole('button', { name: 'View architecture.png' }).click();
  await expect(page.getByRole('dialog', { name: 'Picture' })).toBeVisible();
  await capture('viewer');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Picture' })).toHaveCount(0);
});
