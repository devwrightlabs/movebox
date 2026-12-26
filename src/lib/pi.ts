declare global {
  interface Window {
    Pi?: {
      init: (config: { version: string; sandbox?: boolean }) => void;
      authenticate: (
        scopes: string[],
        onIncompletePaymentFound?: (payment: unknown) => void,
      ) => Promise<{ accessToken?: string; user?: { uid?: string; username?: string } }>;
      createPayment: (
        paymentData: { amount: number; memo: string; metadata: Record<string, unknown> },
        callbacks: {
          onReadyForServerApproval: (paymentId: string) => void;
          onReadyForServerCompletion: (paymentId: string, txid: string) => void;
          onCancel: (paymentId: string) => void;
          onError: (error: Error, payment?: unknown) => void;
        },
      ) => void;
    };
  }
}

export const PI_BROWSER_REQUIRED_MSG = 'Please open MoveBox in the Pi Browser or Pi Developer Portal Sandbox to sign in with Pi.';

export function isSandboxOrigin(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    return new URL(raw).hostname.toLowerCase() === 'sandbox.minepi.com';
  } catch {
    return false;
  }
}

export function isPiSandbox(env?: {
  hostname?: string;
  referrer?: string;
  ancestorOrigins?: ArrayLike<string> | null;
}): boolean {
  const hostname = env?.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  if (hostname.toLowerCase() === 'sandbox.minepi.com') return true;

  const referrer = env?.referrer ?? (typeof document !== 'undefined' ? document.referrer : '');
  if (isSandboxOrigin(referrer)) return true;

  const ancestors =
    env?.ancestorOrigins ??
    (typeof window !== 'undefined' && 'ancestorOrigins' in window.location ? window.location.ancestorOrigins : null);
  if (ancestors) {
    for (let i = 0; i < ancestors.length; i++) {
      if (isSandboxOrigin(ancestors[i])) return true;
    }
  }
  return false;
}

let initialized = false;

export function resetPiInitForTests() {
  initialized = false;
}

export async function ensurePiInit(): Promise<NonNullable<Window['Pi']>> {
  if (typeof window === 'undefined' || !window.Pi) {
    throw new Error(PI_BROWSER_REQUIRED_MSG);
  }
  if (!initialized) {
    if (isPiSandbox()) {
      window.Pi.init({ version: '2.0', sandbox: true });
    } else {
      window.Pi.init({ version: '2.0' });
    }
    initialized = true;
  }
  return window.Pi;
}

export async function authenticateWithPi(timeoutMs = 15000): Promise<{ accessToken: string }> {
  const pi = await ensurePiInit();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const auth = await Promise.race([
      pi.authenticate(['username'], () => {}),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(PI_BROWSER_REQUIRED_MSG)), timeoutMs);
      }),
    ]);
    if (!auth?.accessToken) {
      throw new Error('Pi authentication did not return an accessToken.');
    }
    return { accessToken: auth.accessToken };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function payForPassWithPi(args: {
  tier: string;
  tierName: string;
  amountPi: number;
  approve: (paymentId: string) => Promise<void>;
  complete: (paymentId: string, txid: string) => Promise<void>;
}): Promise<void> {
  const pi = await ensurePiInit();
  await pi.authenticate(['payments'], () => {});
  await new Promise<void>((resolve, reject) => {
    pi.createPayment(
      {
        amount: args.amountPi,
        memo: `MoveBox ${args.tierName} (Powered by PegPay)`,
        metadata: { tier: args.tier, app: 'movebox' },
      },
      {
        onReadyForServerApproval: (paymentId) => {
          args.approve(paymentId).catch(reject);
        },
        onReadyForServerCompletion: (paymentId, txid) => {
          args.complete(paymentId, txid).then(resolve).catch(reject);
        },
        onCancel: () => reject(new Error('Payment cancelled.')),
        onError: (err) => reject(err instanceof Error ? err : new Error('Pi payment error')),
      },
    );
  });
}
