import { useRef } from "react";
import { useTranslation } from "../../i18n";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";

interface ConfirmDialogProps {
  title: string;
  body: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Generic confirmation modal with a title, body text, and confirm/cancel actions. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const t = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(ref, true);

  return (
    <div className="dialog-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="rename-dialog confirm-dialog no-close-dialog"
        ref={ref}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-body"
      >
        <div className="dialog-header">
          <h2 id="confirm-title">{title}</h2>
        </div>
        <p id="confirm-body">{body}</p>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel}>
            {t("cancel")}
          </button>
          <button
            type="button"
            autoFocus
            className="primary-button danger"
            onClick={onConfirm}
          >
            {confirmLabel ?? t("delete")}
          </button>
        </div>
      </div>
    </div>
  );
}
