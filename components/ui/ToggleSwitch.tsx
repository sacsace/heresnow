"use client";

type Props = {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel: string;
};

export function ToggleSwitch({ checked, onChange, disabled, id, ariaLabel }: Props) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative inline-flex min-h-11 min-w-14 shrink-0 touch-manipulation items-center justify-center rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--apple-blue)] disabled:cursor-not-allowed disabled:opacity-45"
    >
      <span
        aria-hidden
        className={`flex h-[1.875rem] w-[3.25rem] items-center rounded-full p-0.5 transition-colors ${
          checked ? "bg-[var(--apple-green)]" : "bg-[var(--fill-secondary)] ring-1 ring-inset ring-black/[0.08]"
        }`}
      >
        <span
          className={`h-[1.625rem] w-[1.625rem] rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none ${
            checked ? "translate-x-[1.375rem]" : "translate-x-0"
          }`}
        />
      </span>
    </button>
  );
}
