import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = { children: ReactNode };
type State = { hasError: boolean };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error details stay out of the UI; production telemetry can hook in here.
  }

  private handleReset = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <main>
          <div role="alert" className="error">
            <h1>Commission Quote</h1>
            <p>An unexpected error occurred while rendering this page.</p>
            <button type="button" onClick={this.handleReset}>
              Try again
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
