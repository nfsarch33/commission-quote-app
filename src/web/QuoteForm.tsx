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

function parseFields(fields: Fields) {
  return QuoteRequest.safeParse({
    loanAmount: toNumber(fields.loanAmount),
    loanTermInMonths: toNumber(fields.loanTermInMonths),
    riskBand: fields.riskBand || undefined,
  });
}

export function QuoteForm({ busy, onSubmit }: Props) {
  const [fields, setFields] = useState<Fields>({ loanAmount: '', loanTermInMonths: '', riskBand: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});

  const set = (name: keyof Fields) => (e: { target: { value: string } }) => {
    setFields((f) => ({ ...f, [name]: e.target.value }));
    setErrors((errs) => ({ ...errs, [name]: undefined }));
  };

  const validateField = (name: keyof Fields) => () => {
    const parsed = parseFields(fields);
    if (parsed.success) {
      setErrors((errs) => ({ ...errs, [name]: undefined }));
      return;
    }
    const issue = toFieldErrors(parsed.error).find((item) => item.field === name);
    setErrors((errs) => ({ ...errs, [name]: issue?.message }));
  };

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = parseFields(fields);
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
  const errorFor = (name: keyof Fields) => (
    <p id={`${name}-error`} className="field-error" aria-hidden={!errors[name]}>
      {errors[name] ?? ''}
    </p>
  );

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="field">
        <label htmlFor="loanAmount">Loan amount (AUD)</label>
        <input
          {...a11y('loanAmount')}
          inputMode="decimal"
          autoComplete="off"
          value={fields.loanAmount}
          onChange={set('loanAmount')}
          onBlur={validateField('loanAmount')}
        />
        {errorFor('loanAmount')}
      </div>
      <div className="field">
        <label htmlFor="loanTermInMonths">Loan term (months)</label>
        <input
          {...a11y('loanTermInMonths')}
          inputMode="numeric"
          autoComplete="off"
          value={fields.loanTermInMonths}
          onChange={set('loanTermInMonths')}
          onBlur={validateField('loanTermInMonths')}
        />
        {errorFor('loanTermInMonths')}
      </div>
      <div className="field">
        <label htmlFor="riskBand">Risk band</label>
        <select
          {...a11y('riskBand')}
          value={fields.riskBand}
          onChange={set('riskBand')}
          onBlur={validateField('riskBand')}
        >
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
