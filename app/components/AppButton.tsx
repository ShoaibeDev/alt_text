import type { ComponentProps, CSSProperties, ReactNode } from "react";

type AppButtonProps = {
  variant?: "primary" | "secondary" | "gradient";
  tone?: "auto" | "neutral" | "critical";
  type?: "button" | "submit" | "reset";
  href?: string;
  disabled?: boolean;
  onClick?: (event: Event) => void;
  command?: string;
  commandFor?: string;
  slot?: string;
  className?: string;
  name?: string;
  value?: string;
  style?: CSSProperties;
  children?: ReactNode;
};

export function AppButton({ variant = "primary", tone, type, href, disabled, onClick, command, commandFor, slot, className, name, value, style, children }: AppButtonProps) {
  if (variant === "gradient") {
    const Tag = href ? "a" : "button";
    return (
      <Tag
        className={className ? `app-btn-gradient ${className}` : "app-btn-gradient"}
        href={href}
        type={href ? undefined : (type ?? "button")}
        disabled={disabled}
        name={name}
        value={value}
        onClick={onClick as never}
        slot={slot}
        style={style}
      >
        {children}
      </Tag>
    );
  }

  const buttonProps = {
    name,
    value,
    variant,
    tone,
    type: href ? undefined : (type ?? "button"),
    href,
    disabled,
    onClick: onClick as never,
    command: command as never,
    commandFor: commandFor as never,
    slot: slot as never,
    className,
    style,
  } as ComponentProps<"s-button">;

  return (
    <s-button {...buttonProps}>
      {children}
    </s-button>
  );
}
