import { pt, usePatientLanguage } from "@/lib/patient-i18n";
import React, { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Uncaught UI error caught by ErrorBoundary:", {
      name: error.name,
      componentStackAvailable: Boolean(errorInfo.componentStack),
    });
  }

  public handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  public render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return <ErrorFallback onReset={this.handleReset} />;
    }

    return this.props.children;
  }
}

function ErrorFallback({ onReset }: { onReset: () => void }) {
  usePatientLanguage();
  return (
    <div className="min-h-screen w-full bg-white flex items-center justify-center px-4 py-10">
      <div className="max-w-md w-full text-center">
        <div className="w-28 h-28 sm:w-32 sm:h-32 rounded-full bg-[#D95B2F]/[0.08] flex items-center justify-center mx-auto mb-6">
          <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-[#D95B2F]/[0.16] flex items-center justify-center">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-[#D95B2F] text-white flex items-center justify-center shadow-sm">
              <AlertTriangle
                className="w-7 h-7 sm:w-8 sm:h-8"
                strokeWidth={2.2}
              />
            </div>
          </div>
        </div>
        <h1 className="text-2xl sm:text-[28px] font-bold text-[#1E293B] tracking-tight mb-2.5">
          {pt("public.something_went_wrong")}
        </h1>
        <p className="text-sm sm:text-[15px] text-[#64748B] leading-relaxed mb-7">
          {pt(
            "public.an_unexpected_error_occurred_while_rendering_this_section",
          )}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center justify-center gap-1.5 px-6 py-2.5 rounded-full bg-[#D95B2F] hover:bg-[#c04e26] text-white text-sm font-medium transition-colors cursor-pointer"
          >
            <RefreshCw size={14} />
            {pt("public.try_again")}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center px-6 py-2.5 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#334155] text-sm font-medium transition-colors cursor-pointer"
          >
            {pt("public.reload_page")}
          </button>
        </div>
      </div>
    </div>
  );
}
