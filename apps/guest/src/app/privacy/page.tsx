import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Privacy & Terms | TableFlow',
  description: 'Guest data privacy notice, cookie disclosure, GDPR controls, and terms of service.',
};

export default function GuestPrivacyPage() {
  const supportEmail = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? 'privacy@tableflow.app';
  const controllerName = process.env.NEXT_PUBLIC_OPERATOR_NAME ?? 'Participating Venue & TableFlow';

  return (
    <main
      style={{
        maxWidth: '640px',
        margin: '0 auto',
        padding: '24px 16px',
        fontFamily: 'system-ui, sans-serif',
        lineHeight: 1.6,
        color: '#0f172a',
      }}
    >
      <h1 style={{ fontSize: '1.5rem', marginBottom: '8px' }}>Privacy Notice &amp; Terms of Service</h1>
      <p style={{ color: '#475569', marginTop: 0 }}>
        Data Controller: <strong>{controllerName}</strong> · Privacy Contact:{' '}
        <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
      </p>

      <section style={{ marginTop: '20px' }}>
        <h2 style={{ fontSize: '1.15rem' }}>1. What Data We Process During Your Table Visit</h2>
        <p>
          TableFlow stores your active table session token, display alias, selected dietary/allergen filters, cart and
          order history, and optional email address when you request an electronic receipt or opt into venue loyalty
          rewards. Card and UPI credentials are processed directly by PCI-compliant payment providers (Stripe / Razorpay)
          and are never stored by TableFlow.
        </p>
      </section>

      <section style={{ marginTop: '20px' }}>
        <h2 style={{ fontSize: '1.15rem' }}>2. Essential Cookies &amp; Local Storage</h2>
        <p>
          We set a strict HTTP-only session cookie (<code>__Host-tf_guest</code> or configured domain equivalent) purely
          to keep your table cart, bill split, and service requests connected while dining. No third-party ad trackers or
          behavioral profiling cookies are used.
        </p>
      </section>

      <section style={{ marginTop: '20px' }}>
        <h2 style={{ fontSize: '1.15rem' }}>3. Your Privacy Rights (Export &amp; Erasure)</h2>
        <p>
          During an active table visit, open <strong>Wi-Fi &amp; Games &rarr; Rewards</strong> to download a JSON export
          of your session and loyalty data (<code>GET /v1/guest/privacy/export</code>) or erase personal identifiers such
          as your receipt email and device tokens (<code>POST /v1/guest/privacy/erase</code>). Completed financial ledger
          entries remain anonymized for statutory tax accounting.
        </p>
      </section>

      <section style={{ marginTop: '20px' }}>
        <h2 style={{ fontSize: '1.15rem' }}>4. Terms of Dining Service</h2>
        <p>
          Prices, applicable GST/VAT rates, and allergen labels are supplied by the dining venue. Guests with severe
          allergies should inform service staff directly before ordering. Electronic receipts issued via QR or email are
          retained for 90 days unless earlier erasure is requested.
        </p>
      </section>
    </main>
  );
}
