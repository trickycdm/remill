import { describe, it, expect } from 'vitest';

// review-http.tsx pulls in route-only modules; the pure helper is safe to import.
import { commentInputFromForm } from '@/lib/review-http';

describe('commentInputFromForm (D68)', () => {
  it('sets askAgent when the checkbox field is present', () => {
    expect(commentInputFromForm({ body: 'x', askAgent: '1' }).askAgent).toBe(true);
  });
  it('only the value 1 asks', () => {
    for (const v of ['0', 'on', 'true', 'yes']) expect(commentInputFromForm({ body: 'x', askAgent: v }).askAgent).toBeUndefined();
  });
  it('leaves askAgent unset when the field is absent or empty', () => {
    expect(commentInputFromForm({ body: 'x' }).askAgent).toBeUndefined();
    expect(commentInputFromForm({ body: 'x', askAgent: '' }).askAgent).toBeUndefined();
  });
});
