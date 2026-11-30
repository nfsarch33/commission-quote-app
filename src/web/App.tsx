import { useState } from 'react';
import type { QuoteRequest, QuoteResponse } from '../shared/quote';
import { QuoteError, requestQuote } from './api';
import { QuoteForm } from './QuoteForm';

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; quote: QuoteResponse }
  | { status: 'error'; error: QuoteError };

const aud = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
const percent = new Intl.NumberFormat('en-AU', { style: 'percent', maximumFractionDigits: 4 });

export function App() {
  const [state, setState] = useState<State>({ status: 'idle' });
  const [lastInput, setLastInput] = useState<QuoteRequest>();

  async function generate(input: QuoteRequest) {
    setLastInput(input);
    setState({ status: 'loading' });
    try {
      setState({ status: 'success', quote: await requestQuote(input) });
    } catch (err) {
      setState({ status: 'error', error: err instanceof QuoteError ? err : new QuoteError('Something went wrong. Please try again.') });
    }
  }

  const busy = state.status === 'loading';
  return (
    <main>
      <h1>Commission Quote</h1>
      <QuoteForm busy={busy} onSubmit={generate} />

      {/* One polite live region, so screen readers hear loading, result and error changes. */}
      <section aria-live="polite" aria-busy={busy} className="result">
        {busy && <p>Generating your quote…</p>}

        {state.status === 'success' && (
          <dl>
            <dt>Quote ID</dt>
            <dd>{state.quote.quoteId}</dd>
            <dt>Commission rate</dt>
            <dd>{percent.format(state.quote.commissionRate)}</dd>
            <dt>Total commission</dt>
            <dd>{aud.format(state.quote.totalCommission)}</dd>
          </dl>
        )}

        {state.status === 'error' && (
          <div role="alert" className="error">
            <p>{state.error.message}</p>
            {state.error.details.length > 0 && (
              <ul>
                {state.error.details.map((d) => (
                  <li key={d.field}>{d.message}</li>
                ))}
              </ul>
            )}
            {state.error.requestId && <p className="ref">Reference: {state.error.requestId}</p>}
            {lastInput && (
              <button type="button" onClick={() => generate(lastInput)}>
                Try again
              </button>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
