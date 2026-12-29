import { describe, expect, it, vi } from 'vitest';
import { connectToLauncher, READY_MESSAGE_TYPE } from './launcher-link.ts';

describe('connectToLauncher', () => {
  it('reports ready to the launcher and stops when the launcher goes away', () => {
    let onDisconnect: (() => void) | undefined;
    const ipc = {
      send: vi.fn(() => true),
      channel: { unref: vi.fn() },
      once: vi.fn((_event: 'disconnect', listener: () => void) => {
        onDisconnect = listener;
      }),
    };
    const stop = vi.fn();

    connectToLauncher('1.4.0-canary.7', stop, ipc);

    expect(ipc.send).toHaveBeenCalledWith({ type: READY_MESSAGE_TYPE, version: '1.4.0-canary.7' });
    expect(ipc.channel.unref).toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    onDisconnect?.();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('does nothing without a launcher', () => {
    const ipc = { once: vi.fn() };

    connectToLauncher('0.0.0-dev', vi.fn(), ipc);

    expect(ipc.once).not.toHaveBeenCalled();
  });
});
