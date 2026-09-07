import type { ReactNode } from "react";

type CardProps = {
  heading?: string;
  children: ReactNode;
};

export function Card({ heading, children }: CardProps) {
  return <s-section heading={heading}>{children}</s-section>;
}

type StatTileProps = {
  label: string;
  value: string;
  icon: string;
  tone?: "default" | "success" | "warning" | "critical";
  /** Optional short helper line rendered under the value. */
  hint?: string;
  /** Optional 0–100 percentage; renders a slim progress bar under the value. */
  progress?: number;
};

export function StatTile({ label, value, icon, tone = "default", hint, progress }: StatTileProps) {
  const clampedProgress = typeof progress === "number"
    ? Math.max(0, Math.min(100, Math.round(progress)))
    : null;

  return (
    <div className={`app-stat-tile app-stat-tile--${tone}`}>
      <span className={`app-stat-tile__icon app-stat-tile__icon--${tone}`} aria-hidden="true">
        <s-icon type={icon as never} />
      </span>
      <div className="app-stat-tile__body">
        <h4>{label}</h4>
        <p>{value}</p>
        {clampedProgress !== null ? (
          <div
            className="app-stat-tile__progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={clampedProgress}
            aria-label={`${label}: ${clampedProgress}%`}
          >
            <span style={{ width: `${clampedProgress}%` }} />
          </div>
        ) : hint ? (
          <span className="app-stat-tile__hint">{hint}</span>
        ) : null}
      </div>
    </div>
  );
}
