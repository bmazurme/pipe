import { leaderGate } from './leader-state';

// Put it directly under @Interval/@Cron: on a site that is no longer the leader the tick does nothing (it returns at once, no log noise).
// Left off the jobs that only look after this process itself (the tunnel, the heartbeat to the external watcher, reading the proxy setting).
export function LeaderOnly(): MethodDecorator {
  return (_target, _key, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (...args: unknown[]) => unknown;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      if (!leaderGate.allowed()) return undefined;

      return original.apply(this, args);
    };

    Object.defineProperty(wrapped, 'name', { value: original.name });
    descriptor.value = wrapped;

    return descriptor;
  };
}
