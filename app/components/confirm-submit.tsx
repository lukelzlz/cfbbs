import { useId, useState } from "react";
import { Form } from "react-router";

type ConfirmSubmitProps = {
  intent: string;
  trigger: string;
  confirmLabel: string;
  warning: string;
  hiddenFields?: Record<string, string>;
  triggerClassName?: string;
};

type ConfirmPromptProps = Omit<
  ConfirmSubmitProps,
  "trigger" | "triggerClassName"
> & {
  onCancel: () => void;
};

/**
 * Two-step destructive submit: the first tap only reveals the consequence and
 * an explicit confirm button, the second submits. Guards against the mis-taps
 * a single-tap POST next to a scrolling list invites.
 */
export function ConfirmSubmit({
  trigger,
  triggerClassName,
  ...props
}: ConfirmSubmitProps) {
  const [armed, setArmed] = useState(false);

  if (!armed) {
    return (
      <button
        type="button"
        className={triggerClassName}
        aria-expanded={false}
        onClick={() => setArmed(true)}
      >
        {trigger}
      </button>
    );
  }

  return <ConfirmPrompt {...props} onCancel={() => setArmed(false)} />;
}

export function ConfirmPrompt({
  intent,
  confirmLabel,
  warning,
  hiddenFields,
  onCancel,
}: ConfirmPromptProps) {
  const warningId = useId();

  return (
    <Form method="post" className="flex w-full flex-col gap-2">
      <input type="hidden" name="intent" value={intent} />
      {Object.entries(hiddenFields ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <p id={warningId} className="text-sm text-red-800">
        {warning}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          aria-describedby={warningId}
          className="rounded-md border border-red-300 bg-red-50 px-4 py-2.5 text-sm font-medium text-red-800 hover:bg-red-100"
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="rounded-md border border-slate-300 px-4 py-2.5 text-sm text-slate-700 hover:bg-slate-50"
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </Form>
  );
}
