/**
 * Deadline-based countdown. The remaining time is always derived from an
 * absolute timestamp so background-tab throttling and page refreshes cannot
 * drift the clock.
 */
export class CountdownTimer {
  constructor({ onTick, onEnd, interval = 100 } = {}) {
    this.onTick = onTick;
    this.onEnd = onEnd;
    this.interval = interval;
    this.endsAt = null;
    this.startedAt = null;
    this.handle = null;
    this.finished = false;
  }

  start(endsAt, { startedAt = Date.now(), duration = Math.max(0, endsAt - startedAt) } = {}) {
    this.stop();
    this.endsAt = Number(endsAt);
    this.startedAt = Number(startedAt);
    this.duration = Math.max(1, Number(duration) || 1);
    this.finished = false;
    this.tick();
    this.handle = window.setInterval(() => this.tick(), this.interval);
  }

  tick() {
    if (!this.endsAt) return;
    const remaining = Math.max(0, this.endsAt - Date.now());
    const progress = Math.max(0, Math.min(1, 1 - remaining / this.duration));
    this.onTick?.(remaining, progress, this.duration);
    if (remaining <= 0 && !this.finished) {
      this.finished = true;
      this.stop();
      this.onEnd?.();
    }
  }

  stop() {
    if (this.handle !== null) {
      window.clearInterval(this.handle);
      this.handle = null;
    }
  }

  get remaining() {
    return this.endsAt ? Math.max(0, this.endsAt - Date.now()) : 0;
  }
}

export function formatClock(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(Number(milliseconds || 0) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes > 0) return `${minutes}:${String(seconds).padStart(2, '0')}`;
  return String(seconds);
}

export function formatSeconds(milliseconds) {
  return `${Math.max(0, Math.ceil(Number(milliseconds || 0) / 1000))} วิ`;
}
