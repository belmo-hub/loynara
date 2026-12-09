import type { ComponentPropsWithRef, MouseEvent, ReactNode } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { cx } from "./cx";
import styles from "./button.module.css";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "danger" | "go";
export type ButtonSize = "sm" | "md" | "lg" | "xl";
type Look = { variant?: ButtonVariant; size?: ButtonSize; block?: boolean };

/** Class list for anything that should look like a button (also used for links). */
export function buttonClassName({ variant = "primary", size = "md", block = false }: Look = {}, extra?: string) {
  return cx(styles.button, styles[variant], styles[size], block && styles.block, extra);
}

/** A loading button ignores presses; server-rendered buttons get no handler at all. */
const swallowClick = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();

type Props = ComponentPropsWithRef<"button"> & Look & { loading?: boolean; icon?: ReactNode;
  /** What the button says once its action succeeded („Gespeichert“). Given from the first render, so the button is as
   *  wide as the wider of its two labels from the start and never jumps when `done` turns on. */
  doneLabel?: string; done?: boolean };

/** While `loading`, the button stays focusable (aria-disabled) so keyboard and screen-reader users keep their place. */
/** A danger button always carries the alert icon, so the warning never rests on colour alone. */
/** Success (O1): with `done` the label crossfades with a blur into a check and `doneLabel`, and one ring leaves the check;
 *  the button then ignores presses until `done` turns off. Under reduced motion the end state shows at once. */
export function Button({ variant, size, block, loading = false, icon = variant === "danger" ? <TriangleAlert size={20} /> : undefined, type = "button", className, disabled, onClick, children, doneLabel, done = false, ...rest }: Props) {
  const success = done && doneLabel !== undefined, idle = loading || success;
  return <button type={type} className={buttonClassName({ variant, size, block }, cx(doneLabel !== undefined && styles.morph, className))} disabled={disabled} aria-disabled={idle || undefined} aria-busy={loading || undefined}
    data-done={success || undefined} onClick={idle ? swallowClick : onClick} {...rest}>
    {icon ? <span className={styles.icon} aria-hidden="true">{icon}</span> : null}
    <span className={styles.label}>{children}</span>
    {loading ? <span className={styles.progress} aria-hidden="true" /> : null}
    {doneLabel !== undefined ? <span className={styles.done}><span className={styles.mark} aria-hidden="true"><Check size={20} /></span>{doneLabel}</span> : null}
  </button>;
}
