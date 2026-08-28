import { render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import IntegracionesPage from './page';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock('@/lib/api', () => ({ api }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ tenantId: 'tenant-1', restaurantId: 'restaurant-1' }),
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  api.mockResolvedValue([]);
});

test('does not offer CalDAV connection controls', async () => {
  render(<IntegracionesPage />);

  expect(
    await screen.findByRole('button', { name: 'Conectar Google Calendar' }),
  ).toBeInTheDocument();
  expect(screen.queryByText(/CalDAV/i)).not.toBeInTheDocument();
});
