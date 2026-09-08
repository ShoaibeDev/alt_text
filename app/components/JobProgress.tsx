type JobProgressProps = {
  total: number;
  succeeded: number;
  failed: number;
  done: number;
  percent: number;
};

export function JobProgress({ total, succeeded, failed, done, percent }: JobProgressProps) {
  return (
    <div className="app-job-progress" role="status" aria-live="polite">
      <div className="app-job-progress__head">
        <span className="app-job-progress__spinner" aria-hidden="true" />
        <strong>Generating alt text</strong>
        <span className="app-job-progress__count">
          {done} of {total} done
          {failed > 0 ? <span className="app-job-progress__failed"> · {failed} failed</span> : null}
        </span>
        <span className="app-job-progress__percent">{percent}%</span>
      </div>
      <div
        className="app-job-progress__bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label={`Generation progress: ${succeeded} completed of ${total}`}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
