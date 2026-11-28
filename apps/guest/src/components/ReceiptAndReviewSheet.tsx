'use client';

import { useState } from 'react';
import {
  type FeedbackCategory,
  type GuestReceiptStatus,
  type GuestReviewResult,
  type SupportedLocale,
} from '@tableflow/shared';
import { Button } from '@tableflow/ui';
import { getApiBaseUrl } from '../lib/guest-api';

interface ReceiptAndReviewSheetProps {
  readonly receiptStatus: GuestReceiptStatus;
  readonly locale: SupportedLocale;
  readonly onClose: () => void;
  readonly onSaveEmail: (email: string, marketingConsent: boolean, locale: SupportedLocale) => Promise<GuestReceiptStatus>;
  readonly onSubmitReview: (rating: number, comment: string | null) => Promise<GuestReviewResult>;
  readonly onTrackGoogleClick: () => Promise<void>;
  readonly onSubmitFeedback: (category: FeedbackCategory, message: string, contactOk: boolean) => Promise<void>;
}

export function ReceiptAndReviewSheet({
  receiptStatus,
  locale,
  onClose,
  onSaveEmail,
  onSubmitReview,
  onTrackGoogleClick,
  onSubmitFeedback,
}: ReceiptAndReviewSheetProps) {
  const [status, setStatus] = useState<GuestReceiptStatus>(receiptStatus);
  const [email, setEmail] = useState('');
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [emailSavedMsg, setEmailSavedMsg] = useState<string | null>(null);
  const [rating, setRating] = useState<number>(0);
  const [comment, setComment] = useState('');
  const [reviewResult, setReviewResult] = useState<GuestReviewResult | null>(null);

  const [fbCategory, setFbCategory] = useState<FeedbackCategory>('food');
  const [fbMessage, setFbMessage] = useState('');
  const [fbContactOk, setFbContactOk] = useState(false);
  const [fbSent, setFbSent] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const pdfHref = `${getApiBaseUrl()}/v1/r/${encodeURIComponent(status.receiptToken)}?format=pdf`;

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    try {
      const updated = await onSaveEmail(email, marketingConsent, locale);
      setStatus(updated);
      setEmailSavedMsg(`Receipt ${updated.receiptNumber} queued for email delivery.`);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to save receipt email');
    }
  };

  const handleRate = async (stars: number) => {
    setRating(stars);
    setErrMsg(null);
    try {
      const res = await onSubmitReview(stars, comment.trim().length > 0 ? comment.trim() : null);
      setReviewResult(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to save rating');
    }
  };

  const handleFeedbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fbMessage.trim().length === 0) {
      return;
    }
    setErrMsg(null);
    try {
      await onSubmitFeedback(fbCategory, fbMessage.trim(), fbContactOk);
      setFbSent(true);
      setFbMessage('');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to send private feedback');
    }
  };

  const effectiveGoogleUrl = reviewResult?.googleReviewUrl ?? status.googleReviewUrl;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-review-title"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 65,
        backgroundColor: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '560px',
          maxHeight: '90vh',
          overflowY: 'auto',
          backgroundColor: 'var(--tf-color-surface)',
          color: 'var(--tf-color-text)',
          borderTopLeftRadius: '16px',
          borderTopRightRadius: '16px',
          padding: '20px',
          display: 'grid',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 id="receipt-review-title" style={{ margin: 0 }}>
            Receipt #{status.receiptNumber}
          </h2>
          <Button variant="secondary" onClick={onClose}>
            Close receipt
          </Button>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <a
            href={status.receiptPath}
            style={{ color: 'var(--tf-color-primary)', fontWeight: 600 }}
          >
            View Online Receipt
          </a>
          <a
            href={pdfHref}
            style={{ color: 'var(--tf-color-primary)', fontWeight: 600 }}
          >
            Download PDF Receipt
          </a>
          <span style={{ fontSize: '0.8rem', color: 'var(--tf-color-text-muted)' }}>
            Status: {status.status.toUpperCase()}
          </span>
        </div>

        <form onSubmit={(e) => { void handleEmailSubmit(e); }} style={{ display: 'grid', gap: '8px' }}>
          <label htmlFor="receipt-email-input" style={{ fontWeight: 600 }}>
            Email my itemized receipt (+ PDF)
          </label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              id="receipt-email-input"
              type="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              placeholder="diner@example.com"
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: '8px',
                border: '1px solid var(--tf-color-border)',
              }}
            />
            <Button type="submit" variant="primary">
              Send Receipt
            </Button>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}>
            <input
              type="checkbox"
              checked={marketingConsent}
              onChange={(e) => {
                setMarketingConsent(e.target.checked);
              }}
            />
            Send me seasonal offers (optional; leave unchecked for receipt-only)
          </label>
          {emailSavedMsg !== null ? (
            <div role="status" style={{ padding: '8px', borderRadius: '8px', backgroundColor: '#dcfce7', color: '#166534' }}>
              {emailSavedMsg}
            </div>
          ) : null}
        </form>

        <section aria-label="Rate your visit" style={{ display: 'grid', gap: '10px', borderTop: '1px solid var(--tf-color-border)', paddingTop: '12px' }}>
          <h3 style={{ margin: 0 }}>How was your meal today?</h3>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {[1, 2, 3, 4, 5].map((star) => (
              <Button
                key={star}
                variant={rating === star ? 'primary' : 'secondary'}
                onClick={() => {
                  void handleRate(star);
                }}
              >
                {star} ★
              </Button>
            ))}
          </div>
          <label htmlFor="review-comment-input" style={{ position: 'absolute', left: '-9999px' }}>
            Optional review note
          </label>
          <input
            id="review-comment-input"
            type="text"
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
            }}
            placeholder="Share a quick highlight or suggestion…"
            style={{ padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}
          />

          {reviewResult !== null ? (
            <div role="status" style={{ padding: '10px', borderRadius: '8px', backgroundColor: '#f8fafc', border: '1px solid var(--tf-color-border)' }}>
              <strong>Thank you for rating {reviewResult.rating}/5!</strong>
              {reviewResult.pointsAwarded > 0 ? (
                <span> +{reviewResult.pointsAwarded} loyalty points earned.</span>
              ) : null}
            </div>
          ) : null}

          {effectiveGoogleUrl !== null ? (
            <div>
              <a
                href={effectiveGoogleUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  void onTrackGoogleClick();
                }}
                style={{
                  display: 'inline-block',
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--tf-color-border)',
                  color: 'var(--tf-color-primary)',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                Share on Google
              </a>
            </div>
          ) : null}
        </section>

        <form
          onSubmit={(e) => {
            void handleFeedbackSubmit(e);
          }}
          style={{
            display: 'grid',
            gap: '8px',
            padding: '12px',
            borderRadius: '10px',
            backgroundColor: reviewResult?.lowRatingUrgentAlert ? '#fef3c7' : '#f8fafc',
            border: '1px solid var(--tf-color-border)',
          }}
        >
          <h4 style={{ margin: 0 }}>
            {reviewResult?.lowRatingUrgentAlert
              ? 'Can we make it right? Message our Manager directly'
              : 'Send private feedback to management'}
          </h4>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <label htmlFor="fb-category">Topic</label>
            <select
              id="fb-category"
              value={fbCategory}
              onChange={(e) => {
                setFbCategory(e.target.value as FeedbackCategory);
              }}
              style={{ padding: '6px', borderRadius: '6px', border: '1px solid var(--tf-color-border)' }}
            >
              <option value="food">Food</option>
              <option value="service">Service</option>
              <option value="ambience">Ambience</option>
              <option value="billing">Billing</option>
              <option value="cleanliness">Cleanliness</option>
              <option value="other">Other</option>
            </select>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}>
              <input
                type="checkbox"
                checked={fbContactOk}
                onChange={(e) => {
                  setFbContactOk(e.target.checked);
                }}
              />
              Okay to contact me
            </label>
          </div>
          <label htmlFor="fb-message" style={{ position: 'absolute', left: '-9999px' }}>
            Private feedback message
          </label>
          <input
            id="fb-message"
            type="text"
            value={fbMessage}
            onChange={(e) => {
              setFbMessage(e.target.value);
            }}
            placeholder="Tell the manager how we can help…"
            style={{ padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--tf-color-border)' }}
          />
          <Button type="submit" variant="secondary">
            Send Private Feedback
          </Button>
          {fbSent ? (
            <div role="status" style={{ fontSize: '0.85rem', color: '#166534', fontWeight: 600 }}>
              Sent privately to the manager on duty.
            </div>
          ) : null}
        </form>

        {errMsg !== null ? (
          <div role="alert" style={{ padding: '8px', borderRadius: '8px', backgroundColor: '#fee2e2', color: '#991b1b' }}>
            {errMsg}
          </div>
        ) : null}
      </div>
    </div>
  );
}
