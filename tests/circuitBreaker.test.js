/**
 * Circuit Breaker Tests
 */

const { CircuitBreaker } = require('../src/utils/circuitBreaker');

describe('CircuitBreaker', () => {
  let cb;

  beforeEach(() => {
    cb = new CircuitBreaker({ failureThreshold: 3, recoveryTimeMs: 100 });
  });

  test('starts in CLOSED state', () => {
    expect(cb.state).toBe('CLOSED');
    expect(cb.isOpen).toBe(false);
  });

  test('calls function normally when CLOSED', async () => {
    const fn = jest.fn().mockResolvedValue('ok');
    const result = await cb.call(fn);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  test('opens after failure threshold is reached', async () => {
    const fail = jest.fn().mockRejectedValue(new Error('fail'));

    for (let i = 0; i < 3; i++) {
      await cb.call(fail).catch(() => {});
    }

    expect(cb.state).toBe('OPEN');
    expect(cb.isOpen).toBe(true);
  });

  test('blocks calls when OPEN', async () => {
    const fail = jest.fn().mockRejectedValue(new Error('fail'));
    for (let i = 0; i < 3; i++) await cb.call(fail).catch(() => {});

    const fn = jest.fn().mockResolvedValue('ok');
    await expect(cb.call(fn)).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
    expect(fn).not.toHaveBeenCalled();
  });

  test('enters HALF_OPEN after recovery time', async () => {
    const fail = jest.fn().mockRejectedValue(new Error('fail'));
    for (let i = 0; i < 3; i++) await cb.call(fail).catch(() => {});
    expect(cb.state).toBe('OPEN');

    // Wait for recovery time
    await new Promise((r) => setTimeout(r, 120));

    // Next call should be allowed (HALF_OPEN)
    const ok = jest.fn().mockResolvedValue('ok');
    await cb.call(ok);
    expect(cb.state).toBe('CLOSED');
  });

  test('goes back to OPEN if HALF_OPEN probe fails', async () => {
    const fail = jest.fn().mockRejectedValue(new Error('fail'));
    for (let i = 0; i < 3; i++) await cb.call(fail).catch(() => {});

    await new Promise((r) => setTimeout(r, 120));

    // Probe also fails
    await cb.call(fail).catch(() => {});
    expect(cb.state).toBe('OPEN');
  });

  test('resets failure count on success', async () => {
    const fail = jest.fn().mockRejectedValue(new Error('fail'));
    const ok = jest.fn().mockResolvedValue('ok');

    await cb.call(fail).catch(() => {});
    await cb.call(fail).catch(() => {}); // 2 failures, not yet open
    await cb.call(ok); // success resets count

    expect(cb.state).toBe('CLOSED');
    expect(cb.failureCount).toBe(0);
  });
});
