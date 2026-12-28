/** Asks once more, in place, before something written is deleted. */
import ui from '../../../components/ui.module.css';
import styles from './notes.module.css';

interface ConfirmProps {
  question: string;
  confirm: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function Confirm({
  question,
  confirm,
  pending,
  onConfirm,
  onCancel,
}: ConfirmProps) {
  return (
    <div className={styles.confirm} role="group" aria-label={question}>
      <p className={styles.confirmText}>{question}</p>
      <button
        type="button"
        className={ui.button}
        disabled={pending}
        onClick={onConfirm}
      >
        {confirm}
      </button>
      <button type="button" className={ui.quiet} onClick={onCancel}>
        Keep it
      </button>
    </div>
  );
}
