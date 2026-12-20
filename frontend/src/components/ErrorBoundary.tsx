import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Top-level React ErrorBoundary preventing single-component rendering failures
 * (e.g. malformed Markdown/Mermaid/EPUB chapters) from white-screening the app.
 */
export default class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || String(error || "未知渲染异常"),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[DocRun ErrorBoundary]", error, info.componentStack);
  }

  handleRecover = () => {
    this.setState({ hasError: false, errorMessage: "" });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-slate-950 p-4 text-slate-100">
        <div className="w-full max-w-md rounded-2xl border border-rose-500/35 bg-slate-900 p-5 shadow-2xl">
          <div className="flex items-center gap-2.5 text-rose-300">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <h2 className="text-sm font-semibold">界面渲染遇到意外错误</h2>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            你的本地笔记与数据均安全保存在磁盘上，并未丢失。可以点击下方按钮尝试恢复界面或重新加载。
          </p>
          {this.state.errorMessage && (
            <pre className="mt-3 max-h-32 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] text-rose-200/90">
              {this.state.errorMessage}
            </pre>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>尝试恢复</span>
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-sky-500/20 px-3.5 py-1.5 text-xs font-medium text-sky-300 ring-1 ring-sky-500/40 hover:bg-sky-500/30"
            >
              重新加载应用
            </button>
          </div>
        </div>
      </div>
    );
  }
}
