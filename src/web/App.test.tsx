// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const QUOTE = { quoteId: 'q-123', commissionRate: 0.0065, totalCommission: 3250 };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function fillAndSubmit(amount = '500,000', term = '360', band = 'MEDIUM') {
  const user = userEvent.setup();
  render(<App />);
  if (amount) await user.type(screen.getByLabelText(/loan amount/i), amount);
  if (term) await user.type(screen.getByLabelText(/loan term/i), term);
  if (band) await user.selectOptions(screen.getByLabelText(/risk band/i), band);
  await user.click(screen.getByRole('button', { name: /generate quote/i }));
  return user;
}

describe('App', () => {
  it('posts to our own /api/quotes and shows the formatted quote', async () => {
    fetchMock.mockResolvedValue(json(200, QUOTE));
    await fillAndSubmit();

    expect(await screen.findByText('q-123')).toBeInTheDocument();
    expect(screen.getByText('0.65%')).toBeInTheDocument();
    expect(screen.getByText('$3,250.00')).toBeInTheDocument();

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/quotes');
    expect(JSON.parse(init.body)).toEqual({ loanAmount: 500000, loanTermInMonths: 360, riskBand: 'MEDIUM' });
    expect(init.headers).not.toHaveProperty('api-key');
  });

  it('disables the button and shows progress while the request is in flight', async () => {
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    await fillAndSubmit();

    const button = screen.getByRole('button', { name: /generating quote/i });
    expect(button).toBeDisabled();
    expect(screen.getByText(/generating your quote/i)).toBeInTheDocument();

    resolve(json(200, QUOTE));
    expect(await screen.findByRole('button', { name: /generate quote/i })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks invalid input with field messages and makes no request', async () => {
    await fillAndSubmit('abc', '1.5', '');

    expect(screen.getByText('Loan amount must be a number')).toBeInTheDocument();
    expect(screen.getByText('Loan term must be a whole number of months')).toBeInTheDocument();
    expect(screen.getByText(/choose a risk band/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/loan amount/i)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText(/loan amount/i)).toHaveAccessibleDescription('Loan amount must be a number');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats hex and exponent notation as invalid, not as numbers', async () => {
    await fillAndSubmit('0x3E8', '1e2', 'LOW');
    expect(screen.getByText('Loan amount must be a number')).toBeInTheDocument();
    expect(screen.getByText('Loan term must be a number')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the server message and reference on failure, and Try again resubmits', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(504, { error: { code: 'UPSTREAM_TIMEOUT', message: 'The quote service took too long to respond. Please try again.', requestId: 'req-9' } }),
      )
      .mockResolvedValueOnce(json(200, QUOTE));
    const user = await fillAndSubmit();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('took too long');
    expect(alert).toHaveTextContent('Reference: req-9');

    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('q-123')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![1].body).toBe(fetchMock.mock.calls[0]![1].body);
  });

  it('explains a network failure when the server cannot be reached', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i);
  });
});
