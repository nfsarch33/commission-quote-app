import type { QuoteRequest } from '../shared/quote';

type Props = { busy: boolean; onSubmit: (input: QuoteRequest) => void };

export function QuoteForm(_props: Props) {
  return <form aria-label="Commission quote form stub" />;
}
