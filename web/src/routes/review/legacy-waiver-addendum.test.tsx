// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReviewResponse } from '@docket/shared';
import { WaiverChecks, WaiverConfirmation } from './PacketScreen';

const ids = ['chk_DKT635', 'chk_DKT645'];
const waiver: NonNullable<ReviewResponse['packet']['failed_check_waivers']> = {
  token: 'legacy-exact-digest',
  decision_version: 0,
  current: true,
  checks: ids.map((id, index) => ({
    check_id: id,
    check_text: index ? 'Warm first words under 10 s' : 'Short pauses under 250 ms',
    check_version: index ? 3 : 4,
    fail_evidence: index ? 'Measured 26.9 s and 25.1 s.' : 'Measured 0.79 s and 0.97 s.',
    gap_index: index,
    gap_text: `Target missed; follow-up ${index ? 'DKT-645' : 'DKT-635'}. (Failed check ${id})`,
    source: 'legacy_candidate',
    valid: true,
    consent: 'pending',
    decided_at: null,
    decided_by: null,
  })),
};

afterEach(cleanup);

describe('DKT-805 owner legacy addendum', () => {
  it('shows both exact measurements and gaps with unchecked separate controls', () => {
    const toggle = vi.fn();
    render(<WaiverChecks waiver={waiver} selected={[]} onToggle={toggle} disabled={false} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(2);
    expect(boxes.every((box) => !box.checked)).toBe(true);
    expect(screen.getAllByText('Older packet: candidate for owner addendum')).toHaveLength(2);
    for (const check of waiver.checks) {
      expect(screen.getByText(check.check_text)).toBeTruthy();
      expect(screen.getByText(new RegExp(check.fail_evidence))).toBeTruthy();
      expect(screen.getByText(new RegExp(check.gap_text.replace(/[()]/g, '\\$&')))).toBeTruthy();
    }
    fireEvent.click(boxes[0]!);
    expect(toggle).toHaveBeenCalledWith(ids[0]);
  });

  it.each(['confirm', 'decline', 'withdraw'] as const)(
    '%s requires a Cancel-focused confirmation and Cancel makes no decision',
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
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByText(/0.79 s/)).toBeTruthy();
      expect(screen.getByText(/26.9 s/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(onCancel).toHaveBeenCalledOnce();
      expect(onConfirm).not.toHaveBeenCalled();
    },
  );
});
