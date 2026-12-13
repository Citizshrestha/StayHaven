import { useState, useEffect, useRef, useCallback } from 'react';
import { CreditCard, Loader2, CheckCircle2, AlertCircle, Shield, Lock, ExternalLink, LogIn, Landmark } from 'lucide-react';
import { toast } from 'react-toastify';
import { useNavigate } from 'react-router-dom';
import PropTypes from 'prop-types';
import {
  createBookingWithPayment, submitBookingReceipt, isAuthenticated,
  getPaymentGatewayConfig, getCheckoutIdempotencyKey, rememberPaymentAttempt, redirectToWalletPayment,
} from '../../../../core/api/services/publicBooking.service';
import Sheet from '../lib/Sheet';
import DirectPaymentPanel from '../../../../shared/components/payments/DirectPayment';
import { useDirectPayment, directPaymentOptions, WALLETS, validateDirectPayment } from '../../../../shared/components/payments/directPaymentData';
import { paymentChoices, directMethodCopy, directAvailability } from '../../../../shared/components/payments/paymentChoices';
import { formatRs } from '../lib/money';

const primaryBtn = 'w-full min-h-[48px] px-6 bg-gradient-to-r from-[#00BFA6] to-[#00E5CC] hover:from-[#00A896] hover:to-[#00D4BB] text-white font-semibold rounded-lg transition-all shadow-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2';

const BookingPaymentModal = ({ isOpen, onClose, bookingData, onPaymentSuccess, onPaymentError, onRoomsChanged, recoveryBooking }) => {
  const navigate = useNavigate();
  const [requestedMethod, setRequestedMethod] = useState(null);
  const [directHold, setDirectHold] = useState(null);
  const hold = recoveryBooking || directHold;
  const [expired, setExpired] = useState(false);
  const [receiptOnly, setReceiptOnly] = useState(false);
  useEffect(() => {
    if (!hold || !isOpen) return undefined;
    const remaining = (hold.deadline ?? Date.parse(hold.paymentHoldExpiresAt)) - Date.now();
    setExpired(!Number.isFinite(remaining) || remaining <= 0 || hold.status !== 'Pending');
    const timer = setTimeout(() => setExpired(true), Math.max(remaining, 0));
    return () => clearTimeout(timer);
  }, [hold, isOpen]);
  const [processing, setProcessing] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const resultRef = useRef(null);
  // Submitting disables or removes the focused button. Keep keyboard users at the result.
  useEffect(() => {
    if (isOpen && !processing) resultRef.current?.focus();
  }, [isOpen, processing, hold?._id, paymentStatus, errorMessage]);
  const [gatewayConfig, setGatewayConfig] = useState(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState(false);
  const [configReload, setConfigReload] = useState(0);
  const [walletAttemptId, setWalletAttemptId] = useState(null);
  const [submittedBooking, setSubmittedBooking] = useState(null);
  const submittingRef = useRef(false);
  const authenticated = isAuthenticated();
  // The hotel's own receiving account and QR codes (never hard-coded). Needs a signed-in guest.
  const direct = useDirectPayment(bookingData?.hotelId, Boolean(isOpen && authenticated));
  const [bankDraft, setBankDraft] = useState({ accountName: '', accountNumber: '', bankName: '', transactionId: '' });
  const [bankErrors, setBankErrors] = useState({});
  const [directOption, setDirectOption] = useState(null);
  // A wallet QR supplies the bank name only for submission. Keep the guest's typed name.
  const bankTransferDetails = WALLETS[directOption] ? { ...bankDraft, bankName: WALLETS[directOption] } : bankDraft;
  const chooseDirectOption = useCallback((id) => {
    setDirectOption(id);
    setBankErrors({});
  }, []);
  // Default to the hotel's first way of paying once it has loaded.
  useEffect(() => {
    if (direct.status !== 'ready') return;
    const ids = directPaymentOptions(direct).map((o) => o.id);
    if (!ids.includes(directOption)) chooseDirectOption(ids[0]);
  }, [direct, directOption, chooseDirectOption]);

  useEffect(() => {
    if (!isOpen || recoveryBooking) return undefined;
    const controller = new AbortController();
    setConfigLoading(true);
    setConfigError(false);
    setGatewayConfig(null);
    // What THIS hotel takes online: its own Khalti / eSewa accounts (the money goes straight to the hotel).
    getPaymentGatewayConfig({ signal: controller.signal, params: bookingData?.hotelId ? { hotel: bookingData.hotelId } : undefined })
      .then((result) => { if (!controller.signal.aborted) setGatewayConfig(result.data); })
      .catch(() => { if (!controller.signal.aborted) setConfigError(true); })
      .finally(() => { if (!controller.signal.aborted) setConfigLoading(false); });
    return () => controller.abort();
  }, [isOpen, configReload, bookingData?.hotelId, recoveryBooking]);

  // Reset transient state each time the dialog opens.
  useEffect(() => {
    if (isOpen) return;
    setRequestedMethod(null);
    setPaymentStatus(null);
    setErrorMessage('');
    setSubmittedBooking(null);
    if (directHold) setReceiptOnly(true);
    submittingRef.current = false;
    setProcessing(false);
  }, [isOpen, directHold]);

  const handleLoginRedirect = useCallback(() => {
    sessionStorage.setItem('pendingBooking', JSON.stringify({ ...bookingData, returnUrl: window.location.pathname }));
    onClose();
    navigate('/guest/login', { state: { from: window.location.pathname, message: 'Sign in to finish your booking. Your dates and room are saved.' } });
  }, [bookingData, navigate, onClose]);

  if (!bookingData) return null;

  // The page's estimate; the server prices the stay when the guest pays.
  const amount = Number(hold?.totalAmount ?? bookingData.totalAmount) || 0;

  const directCopy = directMethodCopy(direct);
  const allMethods = [
    { id: 'esewa', name: 'eSewa', icon: '🟢', description: 'Paid straight to the hotel', badge: 'Popular' },
    { id: 'khalti', name: 'Khalti', icon: '🟣', description: 'Paid straight to the hotel', badge: 'Secure' },
    { id: 'bank', name: directCopy.name, icon: '🏦', description: directCopy.description, badge: null },
  ];
  // Only what this hotel actually takes is listed; if that is one way, it opens directly.
  const walletState = (id) => (configLoading ? 'loading' : gatewayConfig?.[id]?.enabled === true ? 'yes' : 'no');
  const availability = {
    esewa: walletState('esewa'),
    khalti: walletState('khalti'),
    bank: directAvailability(direct.status),
  };
  const choices = paymentChoices(availability, requestedMethod);
  const selectedMethod = hold ? 'bank' : choices.selected;
  const walletSelected = selectedMethod === 'esewa' || selectedMethod === 'khalti';
  const paymentMethods = allMethods.filter((m) => choices.ids.includes(m.id));

  const availabilityNote = (id) => {
    if (id === 'esewa' || id === 'khalti') {
      if (configLoading) return 'Checking availability…';
      if (gatewayConfig?.[id]?.enabled !== true) return gatewayConfig?.paidTo === 'hotel' ? 'Not offered by this hotel' : 'Currently unavailable';
      return gatewayConfig[id].testMode ? 'Test mode: no live payments' : '';
    }
    if (id === 'bank') {
      if (direct.status === 'loading' || direct.status === 'idle') return 'Checking availability…';
      if (direct.status === 'error') return 'Could not load. Close and try again';
      return direct.status === 'off' ? 'Not offered by this hotel' : '';
    }
    return '';
  };
  const isOptionDisabled = (id) => processing || availability[id] !== 'yes';

  const validateBankTransferDetails = () => {
    const found = validateDirectPayment(bankTransferDetails);
    setBankErrors(found);
    const first = Object.values(found)[0];
    if (first) { toast.error(first, { toastId: 'direct-payment-details' }); return false; }
    toast.dismiss('direct-payment-details');
    return true;
  };

  const handlePayment = async (renew = false) => {
    if (processing || submittingRef.current || !selectedMethod) return;
    if (hold && !renew && !validateBankTransferDetails()) return;

    submittingRef.current = true;
    setRequestedMethod(selectedMethod);
    setProcessing(true);
    setErrorMessage('');
    let isRedirecting = false;

    try {
      const payload = {
        ...bookingData,
        paymentMethod: selectedMethod === 'bank' ? 'bank-transfer' : selectedMethod,
        ...(selectedMethod === 'bank' && { holdOnly: true }),
      };
      delete payload.totalAmount; // the server prices the stay; never send our estimate
      delete payload.nights;
      delete payload.hotelName;
      // The API treats an omitted optional field as "use the account's value", but rejects an empty
      // string (400 "Validation failed"). An empty email used to make every such booking fail.
      Object.keys(payload).forEach((key) => { if (payload[key] === '') delete payload[key]; });

      const submitReceipt = hold && !renew;
      const idempotencyKey = submitReceipt ? undefined : await getCheckoutIdempotencyKey('booking', payload, renew);
      const requestTime = Date.now();
      const result = submitReceipt
        ? await submitBookingReceipt(hold._id, bankTransferDetails)
        : await createBookingWithPayment(payload, idempotencyKey);
      if (!walletSelected && !submitReceipt) {
        const reserved = result.data?.booking;
        if (!reserved?._id || !reserved.paymentHoldExpiresAt) throw new Error('Check My bookings for your room hold.');
        if (reserved.directReceiptAt) {
          setSubmittedBooking(reserved);
          setPaymentStatus('submitted');
        } else {
          const deadline = requestTime + (Date.parse(reserved.paymentHoldExpiresAt) - Date.parse(reserved.serverTime));
          const ended = !Number.isFinite(deadline) || deadline <= Date.now() || reserved.status !== 'Pending';
          setExpired(ended);
          setDirectHold({ ...reserved, deadline });
          setReceiptOnly(ended || Boolean(result.replayed));
          if (renew) {
            setBankDraft({});
            setBankErrors({});
          }
        }
        return;
      }

      if (walletSelected) {
        if (!result.success) throw new Error(result.message || 'Payment could not be started. Please check again.');
        if (!/^[a-f\d]{24}$/i.test(result.paymentAttemptId || '')) {
          throw new Error('The server did not return a payment reference. Check your bookings before paying again.');
        }
        rememberPaymentAttempt(idempotencyKey, result.paymentAttemptId);
        setWalletAttemptId(result.paymentAttemptId);
        if (result.requiresRedirect && !result.requiresStatusCheck) {
          redirectToWalletPayment(result);
          isRedirecting = true;
          setPaymentStatus('redirecting');
        } else {
          // A replayed checkout can already be pending or complete. Only the callback may confirm it.
          navigate(`/payment-callback?attempt=${encodeURIComponent(result.paymentAttemptId)}`);
        }
        return;
      }

      if (result.requiresVerification) {
        setSubmittedBooking(result.data?.booking || null);
        setDirectHold(null);
        setBankDraft({});
        setPaymentStatus('submitted');
        return;
      }

      if (result.success && result.data?.booking?.paymentStatus === 'paid') {
        setPaymentStatus('success');
        toast.success('Payment successful!');
        setTimeout(() => { onPaymentSuccess(result.data); onClose(); }, 1200);
      } else {
        throw new Error(result.message || 'Payment failed');
      }
    } catch (err) {
      if (hold) {
        setReceiptOnly(true);
        setErrorMessage(err.response?.data?.message || (renew ? err.message : 'We could not confirm receipt. Check My bookings or resend these details.'));
        return;
      }
      // Refused before any payment started (no room free, the price changed,
      // an earlier payment of yours is still being checked): say exactly why.
      const refusedBeforePaying = err?.status >= 400 && err?.status < 500 && !walletAttemptId;
      if (refusedBeforePaying) {
        setPaymentStatus('error');
        setErrorMessage(err.message);
        toast.error(err.message, { autoClose: 8000, toastId: 'payment-error' });
        if (['ROOM_PRICE_CHANGED', 'NO_ROOMS_FREE'].includes(err.code)) {
          // The page reloads which rooms are free and shows the right price.
          onRoomsChanged?.();
          onClose();
        }
        return;
      }
      setPaymentStatus(walletSelected ? 'pending' : 'error');
      // Wallet checkouts can be in an unknown state, so they get a deliberately cautious message.
      // Bank-transfer failures carry a safe, specific server message (e.g. "room already booked").
      const errorMsg = walletSelected
        ? 'Payment could not be confirmed. Check the same checkout before making another payment.'
        : (err?.message || 'Payment could not be started. Please try again.');
      setErrorMessage(errorMsg);
      toast.error(errorMsg, { autoClose: 5000, toastId: 'payment-error' });
      if (onPaymentError && !walletSelected) onPaymentError(new Error(errorMsg));
    } finally {
      if (!isRedirecting) {
        submittingRef.current = false;
        setProcessing(false);
      }
    }
  };

  const showMethodStep = !paymentStatus && authenticated;
  const locked = processing || paymentStatus === 'redirecting';

  const footer = showMethodStep ? (
    <div className="flex items-center gap-3">
      <button type="button" onClick={onClose} disabled={processing} className="min-h-[48px] px-5 border border-gray-300 text-gray-700 font-semibold rounded-lg hover:bg-gray-100 disabled:opacity-50">
        Cancel
      </button>
      <button type="button" onClick={() => handlePayment()} disabled={processing || !selectedMethod} className={`${primaryBtn} flex-1`}>
        {processing ? (
          <><Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> Processing...</>
        ) : !selectedMethod ? (
          configLoading || availability.bank === 'loading' ? 'Checking payment options…' : 'No payment options available'
        ) : walletSelected ? (
          <><ExternalLink className="w-5 h-5 shrink-0" aria-hidden="true" /> <span>Pay {formatRs(amount)} with {selectedMethod === 'khalti' ? 'Khalti' : 'eSewa'}</span></>
        ) : (
          <><Lock className="w-5 h-5 shrink-0" aria-hidden="true" /> <span>{hold ? 'Submit receipt' : 'Hold room and see payment details'}</span></>
        )}
      </button>
    </div>
  ) : null;

  return (
    <Sheet
      open={isOpen}
      onClose={onClose}
      closeDisabled={locked}
      icon={<CreditCard className="w-5 h-5" aria-hidden="true" />}
      title="Payment"
      subtitle="Secure checkout"
      maxWidth="sm:max-w-2xl"
      footer={footer}
    >
      <div className="space-y-5">
        <div className="bg-gradient-to-br from-[#E5F5F2] to-[#B2EBF2]/30 rounded-xl p-4 sm:p-5 border border-[rgba(0,191,166,0.2)]">
          <h3 className="font-bold text-[#263238] mb-3">{bookingData.hotelName}</h3>
          <dl className="space-y-2 text-sm text-[#546E7A]">
            <div className="flex justify-between gap-3"><dt>Check-in</dt><dd className="font-semibold text-[#263238]">{new Date(bookingData.checkIn).toLocaleDateString()}</dd></div>
            <div className="flex justify-between gap-3"><dt>Check-out</dt><dd className="font-semibold text-[#263238]">{new Date(bookingData.checkOut).toLocaleDateString()}</dd></div>
            <div className="flex justify-between gap-3"><dt>Guests</dt><dd className="font-semibold text-[#263238]">{bookingData.guests?.adults || 2} adult{(bookingData.guests?.adults || 2) > 1 ? 's' : ''}{bookingData.guests?.children ? `, ${bookingData.guests.children} child${bookingData.guests.children > 1 ? 'ren' : ''}` : ''}</dd></div>
          </dl>
          <div className="border-t border-[rgba(0,191,166,0.3)] pt-3 mt-3 flex items-center justify-between gap-3">
            <span className="text-base sm:text-lg font-semibold text-[#263238]">Total amount</span>
            <span className="text-xl sm:text-2xl font-bold text-[#00A896] tabular-nums">{formatRs(amount)}</span>
          </div>
          <p className="mt-2 text-xs text-[#546E7A]">{hold ? 'Amount from your booking reference' : 'The hotel’s current rate is confirmed before you pay.'}</p>
        </div>

        {paymentStatus === 'submitted' && (
          <div ref={resultRef} tabIndex={-1} role="status" className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="flex items-start gap-3">
              <Landmark className="w-6 h-6 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h3 className="font-semibold text-amber-900">Payment submitted</h3>
                <p className="text-sm text-amber-900">
                  {submittedBooking?.status === 'Pending' && Date.parse(submittedBooking.paymentHoldExpiresAt) > Date.now()
                    ? 'Your room is held while the hotel checks the transfer.'
                    : 'The hotel must check your transfer and room availability. Keep your receipt and contact the hotel.'}
                  {' '}Please wait for confirmation. Do not send another payment.
                </p>
                {submittedBooking?.confirmationCode && <p className="text-sm text-amber-900 mt-2">Reference: <strong className="font-mono">{submittedBooking.confirmationCode}</strong></p>}
              </div>
            </div>
            <button
              type="button"
              onClick={() => { onClose(); navigate('/guest-dashboard/bookings'); }}
              className={primaryBtn}
            >
              View my bookings
            </button>
          </div>
        )}

        {paymentStatus === 'success' && (
          <div ref={resultRef} tabIndex={-1} role="status" className="bg-green-50 border border-green-200 rounded-xl p-4 flex items-start gap-3">
            <CheckCircle2 className="w-6 h-6 text-green-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-green-900 mb-1">Payment successful</h3>
              <p className="text-sm text-green-700">Your payment has been processed. Taking you to your confirmation…</p>
            </div>
          </div>
        )}

        {paymentStatus === 'redirecting' && (
          <div role="status" className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-start gap-3">
            <Loader2 className="w-6 h-6 text-blue-600 shrink-0 mt-0.5 animate-spin" aria-hidden="true" />
            <div>
              <h3 className="font-semibold text-blue-900 mb-1">Redirecting to the payment gateway…</h3>
              <p className="text-sm text-blue-700">You are being sent to {selectedMethod === 'khalti' ? 'Khalti' : 'eSewa'} to finish paying. Please keep this tab open.</p>
            </div>
          </div>
        )}

        {(paymentStatus === 'error' || paymentStatus === 'pending') && (
          <div ref={resultRef} tabIndex={-1} role="alert" className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
            <AlertCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex-1 space-y-2">
              <h3 className="font-semibold text-red-900">{walletSelected ? 'Payment status not confirmed' : 'Payment failed'}</h3>
              <p className="text-sm text-red-700">{errorMessage}</p>
              {walletSelected && walletAttemptId && (
                <button type="button" onClick={() => navigate(`/payment-callback?attempt=${encodeURIComponent(walletAttemptId)}`)} className="block min-h-[44px] text-sm font-semibold text-teal-700 underline">
                  Check payment status
                </button>
              )}
              <button
                type="button"
                disabled={processing}
                onClick={() => {
                  if (walletSelected) {
                    if (walletAttemptId) navigate(`/payment-callback?attempt=${encodeURIComponent(walletAttemptId)}`);
                    else handlePayment();
                  } else { setPaymentStatus(null); setErrorMessage(''); }
                }}
                className="block min-h-[44px] text-sm font-semibold text-red-600 underline"
              >
                {walletSelected ? 'Retry same checkout' : 'Try again'}
              </button>
            </div>
          </div>
        )}

        {!authenticated && (
          <div role="alert" className="bg-amber-50 border-2 border-amber-300 rounded-xl p-4 sm:p-5">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-full bg-amber-100 flex items-center justify-center shrink-0"><LogIn className="w-6 h-6 text-amber-600" aria-hidden="true" /></div>
              <div className="flex-1">
                <h3 className="font-bold text-amber-900 mb-1 text-lg">Login required</h3>
                <p className="text-sm text-amber-800 mb-4">Sign in to complete your booking so it appears in your account.</p>
                <button type="button" onClick={handleLoginRedirect} className={`${primaryBtn} sm:w-auto`}>
                  <LogIn className="w-5 h-5" aria-hidden="true" /> Login to continue
                </button>
              </div>
            </div>
          </div>
        )}

        {showMethodStep && (
          <>
            {!hold && <div>
              <h3 className="text-sm font-semibold text-[#263238] mb-3 flex items-center gap-2"><Shield className="w-4 h-4 text-[#00BFA6]" aria-hidden="true" />{choices.single ? `Pay with ${allMethods.find((m) => m.id === choices.single)?.name}` : 'Select payment method'}</h3>
              {configError && (
                <p className="text-sm text-amber-700 mb-3" role="status">
                  Wallet options could not be loaded.{' '}
                  <button type="button" disabled={processing} onClick={() => setConfigReload((v) => v + 1)} className="underline font-semibold min-h-[44px]">Retry</button>
                </p>
              )}
              {choices.none && !configError && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4" role="status">
                  <h4 className="text-sm font-semibold text-amber-900 mb-1">This hotel isn’t taking payments online yet</h4>
                  <p className="text-xs text-amber-800">Nothing has been booked or charged. Contact the hotel to book, or choose another hotel.</p>
                </div>
              )}
              {choices.single === 'bank' && (
                <p className="text-xs text-[#546E7A] -mt-1 mb-1">{directCopy.description}</p>
              )}
              {!choices.single && !choices.none && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Payment method">
                {paymentMethods.map((method) => {
                  const note = availabilityNote(method.id);
                  const selected = selectedMethod === method.id;
                  return (
                    <button
                      key={method.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setRequestedMethod(method.id)}
                      disabled={isOptionDisabled(method.id)}
                      className={`relative min-h-[64px] p-4 rounded-xl border-2 transition-all text-left disabled:opacity-50 disabled:cursor-not-allowed ${selected ? 'border-[#00BFA6] bg-[#E5F5F2]' : 'border-[rgba(0,191,166,0.2)] hover:border-[#00BFA6]/50'}`}
                    >
                      <div className="flex items-start gap-3">
                        <span className="text-2xl" aria-hidden="true">{method.icon}</span>
                        <div className="flex-1 min-w-0 pr-6">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="font-semibold text-[#263238]">{method.name}</h4>
                            {method.badge && <span className="text-[10px] px-1.5 py-0.5 bg-[#00BFA6] text-white rounded-full font-bold uppercase">{method.badge}</span>}
                          </div>
                          <p className="text-xs text-[#546E7A] mt-1">{method.description}</p>
                          {note && <p className="text-xs text-amber-700 mt-1">{note}</p>}
                        </div>
                      </div>
                      {selected && (
                        <span className="absolute top-3 right-3 w-5 h-5 rounded-full bg-[#00BFA6] flex items-center justify-center"><CheckCircle2 className="w-3 h-3 text-white" aria-hidden="true" /></span>
                      )}
                    </button>
                  );
                })}
              </div>
              )}
            </div>}

            {walletSelected && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
                <ExternalLink className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h4 className="text-sm font-semibold text-amber-900 mb-1">Redirect payment</h4>
                  <p className="text-xs text-amber-700">You will be redirected to {selectedMethod === 'khalti' ? 'Khalti' : 'eSewa'}&apos;s secure payment page and brought back here.</p>
                </div>
              </div>
            )}

            {selectedMethod === 'bank' && !hold && direct.status === 'ready' && (
              <p className="text-sm text-[#546E7A]">Hold a room for 15 minutes to see the exact amount and the hotel’s payment instructions.</p>
            )}
            {hold && (
              <div className="space-y-3">
                <div ref={resultRef} tabIndex={-1} className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" role="status">
                  <p>Booking reference <strong>{hold.confirmationCode || hold.bookingId}</strong></p>
                  <p>{expired || hold.status !== 'Pending'
                    ? 'This hold has ended. If you already paid, send your receipt here for the hotel to review.'
                    : 'Room held until ' + new Date(hold.paymentHoldExpiresAt).toLocaleString() + '.'}</p>
                  <p>Already paid? Do not pay again. You can also submit your receipt from My bookings.</p>
                  {errorMessage && <p role="alert" className="mt-2 font-semibold">{errorMessage}</p>}
                  {!expired && receiptOnly && !recoveryBooking && !errorMessage && !bankTransferDetails.proofId && !bankTransferDetails.transactionId && (
                    <button type="button" disabled={processing} className="min-h-[44px] font-semibold underline" onClick={() => setReceiptOnly(false)}>
                      I haven’t paid. Show instructions
                    </button>
                  )}
                  {expired && !recoveryBooking && (
                    <button type="button" disabled={processing} className="min-h-[44px] font-semibold underline" onClick={() => handlePayment(true)}>
                      I haven’t paid. Check availability again
                    </button>
                  )}
                </div>
              <DirectPaymentPanel
                key={hold._id}
                receiptOnly={Boolean(recoveryBooking || receiptOnly || expired || hold.status !== 'Pending')}
                theme="public"
                idPrefix="bt"
                account={direct.account}
                qrs={direct.qrs}
                amountText={formatRs(amount)}
                option={directOption}
                onOption={chooseDirectOption}
                details={bankDraft}
                onDetails={setBankDraft}
                errors={bankErrors}
                onClearError={(k) => setBankErrors((x) => ({ ...x, [k]: undefined }))}
              />
              </div>
            )}

            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-start gap-3">
              <Shield className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h4 className="text-sm font-semibold text-blue-900 mb-1">Secure payment</h4>
                <p className="text-xs text-blue-700">Payments are processed by verified gateways. A booking is confirmed only after the payment is verified on our server.</p>
              </div>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
};

BookingPaymentModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  bookingData: PropTypes.object,
  recoveryBooking: PropTypes.object,
  onPaymentSuccess: PropTypes.func.isRequired,
  onRoomsChanged: PropTypes.func,
  onPaymentError: PropTypes.func,
};

export default BookingPaymentModal;
