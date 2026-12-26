export interface ToastMessage {
  id: number;
  text: string;
  tone: 'success' | 'error' | 'info';
}

export function Toast({ toast, onDismiss }: { toast: ToastMessage | null; onDismiss: () => void }) {
  if (!toast) return null;
  return (
    <div className={`toast toast-${toast.tone}`} role="status" aria-live="polite">
      <span>{toast.text}</span>
      <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={onDismiss}>
        ✕
      </button>
    </div>
  );
}
