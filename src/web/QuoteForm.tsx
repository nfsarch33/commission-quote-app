import { useState, type FormEvent } from 'react';
import { QuoteRequest, RISK_BANDS, toFieldErrors } from '../shared/quote';

type Fields = { loanAmount: string; loanTermInMonths: string; riskBand: string };
type Props = { busy: boolean; onSubmit: (input: QuoteRequest) => void };

// Text inputs give us the raw string: "" becomes "missing" and anything that isn't plain digits
// becomes NaN, and the shared schema has a clear message for each. Commas and spaces are allowed.
// The regex stops Number() from accepting forms like "0x3E8" or "1e6".
function toNumber(s: string) {
  const cleaned = s.replace(/[,\s]/g, '');
  if (cleaned === '') return undefined;
  return /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : NaN;
}

export function QuoteForm({ busy, onSubmit }: Props) {
  const [fields, setFields] = useState<Fields>({ loanAmount: '', loanTermInMonths: '', riskBand: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});

  const set = (name: keyof Fields) => (e: { target: { value: string } }) => {
    setFields((f) => ({ ...f, [name]: e.target.value }));
    setErrors((errs) => ({ ...errs, [name]: undefined }));
  };

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = QuoteRequest.safeParse({
      loanAmount: toNumber(fields.loanAmount),
      loanTermInMonths: toNumber(fields.loanTermInMonths),
      riskBand: fields.riskBand || undefined,
    });
    if (!parsed.success) {
      // First message per field wins.
      const next: typeof errors = {};
      for (const { field, message } of toFieldErrors(parsed.error)) next[field as keyof Fields] ??= message;
      setErrors(next);
      return;
    }
    onSubmit(parsed.data);
  }

  const a11y = (name: keyof Fields) => ({
    id: name,
    name,
    'aria-invalid': Boolean(errors[name]),
    'aria-describedby': errors[name] ? `${name}-error` : undefined,
  });
  const errorFor = (name: keyof Fields) =>
    errors[name] && (
      <p id={`${name}-error`} className="field-error">
        {errors[name]}
      </p>
    );

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="field">
        <label htmlFor="loanAmount">Loan amount (AUD)</label>
        <input {...a11y('loanAmount')} inputMode="decimal" autoComplete="off" value={fields.loanAmount} onChange={set('loanAmount')} />
        {errorFor('loanAmount')}
      </div>
      <div className="field">
        <label htmlFor="loanTermInMonths">Loan term (months)</label>
        <input {...a11y('loanTermInMonths')} inputMode="numeric" autoComplete="off" value={fields.loanTermInMonths} onChange={set('loanTermInMonths')} />
        {errorFor('loanTermInMonths')}
      </div>
      <div className="field">
        <label htmlFor="riskBand">Risk band</label>
        <select {...a11y('riskBand')} value={fields.riskBand} onChange={set('riskBand')}>
          <option value="">Select a risk band</option>
          {RISK_BANDS.map((band) => (
            <option key={band} value={band}>
              {band}
            </option>
          ))}
        </select>
        {errorFor('riskBand')}
      </div>
      <button type="submit" disabled={busy}>
        {busy ? 'Generating quote…' : 'Generate Quote'}
      </button>
    </form>
  );
}
