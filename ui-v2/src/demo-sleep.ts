import type { LiveEvent, Now } from "./api/bindings";
import type { LiveHandlers, Transport } from "./api/transport";

/** The demo data source (v1, untouched) never sleeps. The real poller does:
 *  it stops between sunset and sunrise. This wrapper gives the demo the same
 *  behaviour from the sun times the demo itself reports. */
function asleepAt(now: Now, nowSeconds: number): { sleeping: boolean; resumes_at: number | null } {
  const { sunrise_at: rise, sunset_at: set } = now;
  if (typeof rise !== "number" || typeof set !== "number") return { sleeping: false, resumes_at: null };
  if (nowSeconds < rise) return { sleeping: true, resumes_at: rise };
  if (nowSeconds >= set) return { sleeping: true, resumes_at: rise + 86_400 };
  return { sleeping: false, resumes_at: null };
}

function patched(now: Now): Now {
  const state = asleepAt(now, Date.now() / 1000);
  return { ...now, poller: { ...now.poller, ...state } };
}

export function withDemoSleep(inner: Transport): Transport {
  const wrapped: Transport = {
    registry: () => inner.registry(),
    now: () => inner.now().then(patched),
    curve: () => inner.curve(),
    weather: (date) => inner.weather(date),
    day: (date, points) => inner.day(date, points),
    days: (from, to) => inner.days(from, to),
    exportUrl: (date, refresh) => inner.exportUrl(date, refresh),
    openLive(handlers: LiveHandlers) {
      return inner.openLive({
        ...handlers,
        event(event: LiveEvent) {
          if (event?.type === "reading") {
            const { type: _type, ...now } = event as Now & { type: string };
            const next = patched(now as Now);
            // The store clears "asleep" on every reading, so say it again after each one.
            handlers.event({ type: "reading", ...next } as LiveEvent);
            if (next.poller.sleeping) handlers.event({ type: "poller", sleeping: true, resumes_at: next.poller.resumes_at, window: next.poller.window } as LiveEvent);
            return;
          }
          handlers.event(event);
        },
      });
    },
  };
  return wrapped;
}
