// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Link } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { QuietLeadClock, quietLeadText } from './QuietLead';

afterEach(cleanup);

const quiet = {
  silent_since: '2026-12-01T10:00:00.000Z',
  lease_expires_at: '2026-12-01T11:00:00.000Z',
  holder: 'claude · worker-1',
};
const now = new Date('2026-12-01T10:47:00.000Z');

describe('quiet lead clock', () => {
  it('names silence, remaining lease and holder on hover and focus', async () => {
    render(<QuietLeadClock quiet={quiet} now={now} />);
    const icon = screen.getByRole('img', { name: /Quiet lead · silent 47m/ });
    expect(icon.getAttribute('title')).toBe(quietLeadText(quiet, now));
    expect(icon.getAttribute('data-tip')).toContain('lease expires in 13m');
    expect(icon.getAttribute('aria-label')).toContain('holder claude · worker-1');
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(icon);
  });

  it('keeps the visible ticket title in its parent link name and adds no nested tab stop', async () => {
    render(
      <MemoryRouter>
        <Link to="/items/RCP-17">
          Planner bug <QuietLeadClock quiet={quiet} withinControl now={now} />
        </Link>
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: /Planner bug.*Quiet lead/ });
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(link);
    expect(link.querySelector('[data-quiet-lead]')?.getAttribute('tabindex')).toBeNull();
  });

  it('states an expired or unknown lease without implying a renewal', () => {
    expect(quietLeadText({ ...quiet, lease_expires_at: null }, now)).toContain(
      'no lease time recorded',
    );
    expect(
      quietLeadText({ ...quiet, lease_expires_at: '2026-12-01T10:30:00.000Z' }, now),
    ).toContain('lease expired');
  });
});
