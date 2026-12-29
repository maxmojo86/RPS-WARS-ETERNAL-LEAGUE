import crypto from 'node:crypto';
import type { PaymentStatus } from '../../shared/fanzoneTypes.ts';

export interface CheckoutSessionInput {
  campaignId: string;
  packageName: string;
  amountMyr: number;
  currency: 'MYR';
  customerEmail: string;
}

export interface CheckoutSessionResult {
  provider: 'sandbox' | 'stripe';
  mode: 'sandbox' | 'live';
  providerSessionId: string;
  status: PaymentStatus;
  checkoutNotice: string;
}

export interface ConfirmPaymentResult {
  status: PaymentStatus;
  providerReceiptRef: string;
  confirmedAt: string;
}

export interface PaymentProviderDescriptor {
  provider: 'sandbox' | 'stripe';
  mode: 'sandbox' | 'live';
  livePaymentsEnabled: boolean;
  label: string;
  notice: string;
}

/**
 * Payment provider abstraction prepared for future Stripe Checkout integration
 * while keeping sandbox-only simulated payments active in this environment.
 */
export interface IPaymentProvider {
  describeProvider(): PaymentProviderDescriptor;
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult>;
  confirmSandboxPayment(providerSessionId: string): Promise<ConfirmPaymentResult>;
  refundPayment(providerSessionId: string): Promise<{ status: PaymentStatus; refundedAt: string }>;
}

export class SandboxPaymentProvider implements IPaymentProvider {
  public describeProvider(): PaymentProviderDescriptor {
    return {
      provider: 'sandbox',
      mode: 'sandbox',
      livePaymentsEnabled: false,
      label: 'RPSN Sandbox Checkout (Simulated — No Real Charge)',
      notice:
        'Sandbox mode active. Simulated payments reserve inventory and queue your campaign for Commercial Manager moderation without charging any card or bank account.',
    };
  }

  public async createCheckoutSession(
    input: CheckoutSessionInput,
  ): Promise<CheckoutSessionResult> {
    const suffix = crypto.randomBytes(6).toString('hex');
    const providerSessionId = `sbx_sess_${input.campaignId.slice(0, 8)}_${suffix}`;
    return {
      provider: 'sandbox',
      mode: 'sandbox',
      providerSessionId,
      status: 'PENDING',
      checkoutNotice: `Sandbox checkout created for ${input.packageName} (RM${input.amountMyr} MYR). Confirm in sandbox to submit for moderation.`,
    };
  }

  public async confirmSandboxPayment(
    providerSessionId: string,
  ): Promise<ConfirmPaymentResult> {
    const hash = crypto
      .createHash('sha256')
      .update(providerSessionId)
      .digest('hex')
      .slice(0, 10)
      .toUpperCase();
    return {
      status: 'PAID_SANDBOX',
      providerReceiptRef: `SBX-RCPT-${hash}`,
      confirmedAt: new Date().toISOString(),
    };
  }

  public async refundPayment(
    _providerSessionId: string,
  ): Promise<{ status: PaymentStatus; refundedAt: string }> {
    return {
      status: 'REFUNDED',
      refundedAt: new Date().toISOString(),
    };
  }
}

/**
 * Placeholder Stripe Checkout adapter interface for future production activation.
 * Intentionally refuses live charges until STRIPE_SECRET_KEY & webhook signing are provisioned.
 */
export class StripeCheckoutProviderStub implements IPaymentProvider {
  public describeProvider(): PaymentProviderDescriptor {
    return {
      provider: 'stripe',
      mode: 'live',
      livePaymentsEnabled: false,
      label: 'Stripe Checkout (Not Activated)',
      notice:
        'Stripe Checkout is prepared as an interface but disabled in this build. Use Sandbox Checkout for testing.',
    };
  }

  public async createCheckoutSession(): Promise<CheckoutSessionResult> {
    throw new Error(
      'Stripe Checkout is not enabled in this build. Configure Stripe credentials and webhook verification before enabling live payments.',
    );
  }

  public async confirmSandboxPayment(): Promise<ConfirmPaymentResult> {
    throw new Error('Stripe Checkout payments must be confirmed via verified Stripe webhooks.');
  }

  public async refundPayment(): Promise<{ status: PaymentStatus; refundedAt: string }> {
    throw new Error('Stripe Checkout refunds require live Stripe API integration.');
  }
}
