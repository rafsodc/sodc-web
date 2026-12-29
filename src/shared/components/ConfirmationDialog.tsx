import { useId, useRef, type ReactNode } from "react";
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from "@mui/material";

export interface ConfirmationDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  pending?: boolean;
  pendingLabel?: string;
  error?: string | null;
  disableRestoreFocus?: boolean;
  onExited?: (root: HTMLDivElement | null) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmationDialog({
  open,
  title,
  children,
  confirmLabel = "Delete",
  confirmDisabled = false,
  pending = false,
  pendingLabel = "Deleting…",
  error,
  disableRestoreFocus = false,
  onExited,
  onConfirm,
  onCancel,
}: ConfirmationDialogProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  const rootRef = useRef<HTMLDivElement>(null);

  return (
    <Dialog
      ref={rootRef}
      open={open}
      disableRestoreFocus={disableRestoreFocus}
      slotProps={{ transition: { onExited: () => onExited?.(rootRef.current) } }}
      onClose={() => { if (!pending) onCancel(); }}
      disableEscapeKeyDown={pending}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      maxWidth="xs"
      fullWidth
    >
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent id={descriptionId}>
        {children}
        {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button autoFocus color="inherit" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="contained" color="error" disabled={pending || confirmDisabled} onClick={onConfirm}>
          {pending ? pendingLabel : confirmLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
