import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: 'primary' | 'secondary' | 'danger' | undefined;
  readonly loading?: boolean | undefined;
  readonly children: ReactNode;
}

export function Button({
  variant = 'primary',
  loading = false,
  disabled,
  children,
  style,
  type = 'button',
  ...rest
}: ButtonProps) {
  const bg =
    variant === 'primary'
      ? 'var(--tf-color-primary, #b45309)'
      : variant === 'danger'
        ? 'var(--tf-color-danger, #b91c1c)'
        : 'var(--tf-color-surface-alt, #f8fafc)';
  const fg =
    variant === 'secondary'
      ? 'var(--tf-color-text, #0f172a)'
      : 'var(--tf-color-primary-contrast, #ffffff)';

  return (
    <button
      type={type}
      disabled={disabled === true || loading}
      aria-busy={loading}
      style={{
        minHeight: '48px',
        minWidth: '48px',
        paddingInline: '16px',
        paddingBlock: '12px',
        borderRadius: 'var(--tf-radius-md, 10px)',
        border: '1px solid var(--tf-color-border, #cbd5e1)',
        backgroundColor: bg,
        color: fg,
        fontSize: '1rem',
        fontWeight: 600,
        cursor: disabled === true || loading ? 'not-allowed' : 'pointer',
        transition: 'opacity var(--tf-motion-fast, 150ms) ease',
        ...style,
      }}
      {...rest}
    >
      {loading ? 'Processing…' : children}
    </button>
  );
}
