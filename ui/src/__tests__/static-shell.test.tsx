import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StaticShell } from '../components/StaticShell';

describe('StaticShell', () => {
  it('renders real navigation with an honest disconnected state', () => {
    render(<StaticShell />);
    expect(screen.getByRole('heading', { name: /hall of the mind/i })).toBeVisible();
    expect(screen.getByRole('navigation', { name: /workspace views/i })).toBeVisible();
    expect(screen.getByRole('button', { name: /graph/i })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/offline/i);
    expect(screen.getByText(/no workspace data is displayed/i)).toBeVisible();
    expect(screen.queryByText(/BFF|core API/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /graph/i }));
    expect(screen.getByRole('heading', { name: /knowledge graph/i })).toBeVisible();
  });
});
