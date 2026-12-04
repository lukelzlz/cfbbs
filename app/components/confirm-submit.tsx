import { useEffect, useId, useRef, useState, type Ref } from "react";
import { Form, useNavigation } from "react-router";

type ConfirmSubmitProps = {
  intent: string;
  trigger: string;
  confirmLabel: string;
  pendingLabel: string;
  warning: string;
  hiddenFields?: Record<string, string>;
  triggerClassName?: string;
};

type ConfirmPromptProps = Omit<
  ConfirmSubmitProps,
  "trigger" | "triggerClassName"
> & {
  id: string;
  onCancel: () => void;
  confirmRef?: Ref<HTMLButtonElement>;
};

/**
 * Two-step destructive submit: the first step only reveals the consequence and
 * an explicit confirm button, the second submits. Guards against the mis-taps
 * a single-tap POST next to a scrolling list invites.
 *
 * The trigger stays mounted so it can own `aria-expanded`/`aria-controls` and
 * take focus back on cancel; arming moves focus into the panel, which is
 * announced because the warning is an alert.
 */
export function ConfirmSubmit({
  trigger,
  triggerClassName,
  ...props
}: ConfirmSubmitProps) {
  const [armed, setArmed] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const navigation = useNavigation();
  const submitting = navigation.state !== "idle";

  useEffect(() => {
    if (armed) confirmRef.current?.focus();
  }, [armed]);

  return (
    <div className="contents">
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-expanded={armed}
        aria-controls={armed ? panelId : undefined}
        disabled={submitting}
        onClick={() => setArmed(true)}
      >
        {trigger}
      </button>
      {armed ? (
        <ConfirmPrompt
          {...props}
          id={panelId}
          confirmRef={confirmRef}
          onCancel={() => {
            setArmed(false);
            triggerRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

export function ConfirmPrompt({
  id,
  intent,
  confirmLabel,
  pendingLabel,
  warning,
  hiddenFields,
  onCancel,
  confirmRef,
}: ConfirmPromptProps) {
  const warningId = useId();
  const navigation = useNavigation();
  const submitting = navigation.state !== "idle";

  return (
    <Form id={id} method="post" className="flex w-full flex-col gap-2">
      <input type="hidden" name="intent" value={intent} />
      {Object.entries(hiddenFields ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <p id={warningId} role="alert" className="text-sm text-red-800">
        {warning}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          ref={confirmRef}
          type="submit"
          disabled={submitting}
          aria-describedby={warningId}
          className="rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-800 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? pendingLabel : confirmLabel}
        </button>
        <button
          type="button"
          disabled={submitting}
          className="rounded-md border border-slate-300 px-4 py-2.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </Form>
  );
}
