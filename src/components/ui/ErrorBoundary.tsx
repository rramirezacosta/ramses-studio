import { Component, type ReactNode } from 'react'
import { useTranslation, type TranslationKey } from '../../i18n'

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string

interface ErrorBoundaryProps {
  children: ReactNode
  fallback?: ReactNode
}

interface ErrorBoundaryInnerProps extends ErrorBoundaryProps {
  t: Translate
}

interface ErrorBoundaryState {
  hasError: boolean
  error: Error | null
}

/** Catches Render errors in child components and displays a fallback instead of blanking the app. */
class ErrorBoundaryInner extends Component<ErrorBoundaryInnerProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryInnerProps) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary caught:', error)
  }

  render() {
    if (this.state.hasError) {
      return (
        this.props.fallback ?? (
          <div className="error-boundary" role="alert">
            <h2>{this.props.t('errorBoundaryTitle')}</h2>
            <pre>{this.state.error?.message ?? String(this.state.error)}</pre>
            <button
              type="button"
              className="primary-button"
              onClick={() => this.setState({ hasError: false, error: null })}
            >
              {this.props.t('errorBoundaryRetry')}
            </button>
          </div>
        )
      )
    }
    return this.props.children
  }
}

/** Class-based boundaries can't use hooks, so the translation hook lives in this wrapper. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  const t = useTranslation()
  return <ErrorBoundaryInner {...props} t={t} />
}
