import { useEffect, useRef } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';

export type ConfirmAction = { message: string; label: string; run: () => void };
export type RequestConfirm = (action: ConfirmAction) => void;

export function WorkspaceConfirm({ action, onCancel, onConfirm }: { action: ConfirmAction; onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, [action]);

  return <section className="ide-confirm" aria-label="Confirm action" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); onCancel(); }
  }}>
    <p role="alert"><ShieldAlert size={16} aria-hidden="true" /><span>{action.message}</span></p>
    <div className="ide-confirm-actions">
      <button ref={cancel} type="button" className="ui-button popup-btn popup-btn-cancel" title="Cancel" aria-label="Cancel" onClick={onCancel}><X size={15} aria-hidden="true" /></button>
      <button type="button" className="ui-button popup-btn popup-btn-danger" title={action.label} aria-label={action.label} onClick={onConfirm}><Check size={15} aria-hidden="true" /></button>
    </div>
  </section>;
}
