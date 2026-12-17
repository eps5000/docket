// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewResponse } from '@docket/shared';
import { WaiverChecks, WaiverConfirmation } from './PacketScreen';

const checkId = 'chk_01MA0V594418MKBTKPKS6D3GXV';
const waiver: NonNullable<ReviewResponse['packet']['failed_check_waivers']> = {
  token: 'snapshot',
  decision_version: 0,
  current: true,
  checks: [
    {
      check_id: checkId,
      check_text: 'Event loop pauses under 250 ms',
      check_version: 4,
      fail_evidence: 'Measured peak 0.79 s; 25 answers over 250 ms.',
      gap_index: 0,
      gap_text: `Target missed; follow-up DKT-635. (Failed check ${checkId})`,
      source: 'submitted',
      valid: true,
      consent: 'pending',
      decided_at: null,
      decided_by: null,
    },
  ],
};
afterEach(cleanup);

describe('DKT-802 owner failed-check consent', () => {
  it('shows the exact failure and packet gap beside an unchecked control', () => {
    const toggle = vi.fn();
    render(<WaiverChecks waiver={waiver} selected={[]} onToggle={toggle} disabled={false} />);
    const checkbox = screen.getByRole('checkbox', {
      name: `Accept measured failure for ${checkId}`,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText('Event loop pauses under 250 ms')).toBeTruthy();
    expect(screen.getByText(/Measured peak 0.79 s/)).toBeTruthy();
    expect(screen.getByText(/Target missed; follow-up DKT-635/)).toBeTruthy();
    expect(screen.getByText(/Consent: pending/)).toBeTruthy();
    fireEvent.click(checkbox);
    expect(toggle).toHaveBeenCalledWith(checkId);
  });

  it('disables consent when its check snapshot no longer matches', () => {
    render(
      <WaiverChecks
        waiver={{ ...waiver, checks: [{ ...waiver.checks[0]!, valid: false }] }}
        selected={[]}
        onToggle={vi.fn()}
        disabled={false}
      />,
    );
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/request a fresh reviewed snapshot/)).toBeTruthy();
  });

  it.each(['review', 'confirm'] as const)(
    'focuses Cancel before %s consent and Cancel sends no decision',
    (action) => {
      const onCancel = vi.fn();
      const onConfirm = vi.fn();
      render(
        <WaiverConfirmation
          action={action}
          checks={waiver.checks}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />,
      );
      const dialog = screen.getByRole('dialog');
      const cancel = screen.getByRole('button', { name: 'Cancel' });
      expect(dialog.contains(cancel)).toBe(true);
      expect(document.activeElement).toBe(cancel);
      expect(screen.getAllByText(new RegExp(checkId))).toHaveLength(2);
      expect(screen.getByText(/Measured peak 0.79 s/)).toBeTruthy();
      expect(screen.getByText(/may immediately close this Epic/)).toBeTruthy();
      fireEvent.click(cancel);
      expect(onCancel).toHaveBeenCalledOnce();
      expect(onConfirm).not.toHaveBeenCalled();
    },
  );
});
